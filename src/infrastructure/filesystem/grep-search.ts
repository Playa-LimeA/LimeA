import { spawn } from 'node:child_process';
import { basename, dirname, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { searchMatcher } from './search-pattern.ts';
import type { FileSearchScope } from '../../harness/ports/file-search.ts';
import { FileSearchError } from '../../harness/ports/file-search.ts';
import {
  GREP_DEFAULT_LIMIT,
  SEARCH_MAX_RESULT_BYTES,
  SEARCH_TIMEOUT_MS,
  SEARCH_VCS_DIRECTORIES,
  grepResultSchema,
  type GrepInput,
  type GrepResult,
} from '../../shared/contracts/tools/search.ts';
import {
  displaySearchPath,
  inspectSearchEntry,
  resolveSearchTarget,
  sameSearchPath,
  searchFailure,
  searchInside,
} from './search-path.ts';

type JsonText = { text?: string; bytes?: string };
interface RipgrepEvent {
  type: string;
  data: { path?: JsonText; lines?: JsonText; line_number?: number; binary_offset?: number | null };
}
function readJsonText(value: JsonText | undefined): string {
  if (typeof value?.text === 'string') return value.text;
  if (typeof value?.bytes === 'string') {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value.bytes, 'base64'));
    } catch {
      throw new FileSearchError('search-unsupported-encoding');
    }
  }
  throw new FileSearchError('search-io-failed');
}
export async function grepFiles(
  input: GrepInput,
  scope: FileSearchScope,
  binary: () => Promise<string>,
  timeoutMs = SEARCH_TIMEOUT_MS,
): Promise<GrepResult> {
  const deadline = performance.now() + timeoutMs;
  const target = await resolveSearchTarget(
    scope.approvedSearchPath ?? input.path ?? '.',
    scope,
    false,
  );
  const root = target.kind === 'file' ? dirname(target.path) : target.path;
  const mode = input.output_mode ?? 'files_with_matches',
    limit = input.head_limit ?? GREP_DEFAULT_LIMIT,
    offset = input.offset ?? 0;
  const result: GrepResult = {
    type: 'grep',
    rootPath: target.path,
    mode,
    files: [],
    entries: [],
    observedMatches: 0,
    appliedLimit: limit,
    appliedOffset: offset,
    scanComplete: true,
    truncated: false,
    truncationReason: null,
  };
  if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
  const executable = await binary();
  if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
  if (performance.now() >= deadline) throw new FileSearchError('search-timeout');
  await inspectSearchEntry(root, target.path);
  const args = [
    '--no-config',
    '--hidden',
    '--no-ignore-parent',
    '--no-ignore-global',
    '--no-require-git',
    '--sort',
    'path',
    '--color',
    'never',
    '--json',
    '--encoding',
    // Keep original bytes so JSON's base64 form exposes invalid UTF-8 to the strict decoder.
    'none',
  ];
  if (input['-i']) args.push('-i');
  const matchesPath = input.glob ? searchMatcher(input.glob) : undefined;
  for (const name of SEARCH_VCS_DIRECTORIES)
    args.push('--glob', `!${name}`, '--glob', `!**/${name}/**`);
  if (mode === 'content' && input.context) args.push('-C', String(input.context));
  args.push('-e', input.pattern, '--', target.kind === 'file' ? basename(target.path) : '.');
  const child = spawn(executable, args, {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = Promise.withResolvers<{ code: number | null; signal: NodeJS.Signals | null }>();
  void closed.promise.catch(() => {});
  child.once('error', () => closed.reject(new FileSearchError('search-engine-unavailable')));
  child.once('close', (code, signal) => closed.resolve({ code, signal }));
  let stderr = '',
    pending = '',
    totalEntries = 0,
    failure: unknown;
  let stopReason: 'cancelled' | 'time-limit' | 'result-limit' | 'byte-limit' | null = null;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const stop = (reason: NonNullable<typeof stopReason>) => {
    stopReason ??= reason;
    child.kill();
    escalation ??= setTimeout(() => child.kill('SIGKILL'), 500);
  };
  const cancel = () => stop('cancelled');
  scope.signal.addEventListener('abort', cancel, { once: true });
  if (scope.signal.aborted) cancel();
  const timer = setTimeout(() => stop('time-limit'), Math.max(0, deadline - performance.now()));
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(0, 4096);
  });
  let current:
    | {
        path: string;
        display: string;
        count: number;
        rows: GrepResult['entries'];
        rowsBytes: number;
        candidates: number;
        overflow: boolean;
        mtimeMs: number;
        size: number;
        binary: boolean;
        included: boolean;
      }
    | undefined;
  const take = (row: string | GrepResult['entries'][number]) => {
    totalEntries++;
    if (totalEntries <= offset) return;
    const length = mode === 'files_with_matches' ? result.files.length : result.entries.length;
    if (length >= limit) {
      stop('result-limit');
      return;
    }
    const next =
      typeof row === 'string'
        ? { ...result, files: [...result.files, row] }
        : { ...result, entries: [...result.entries, row] };
    if (Buffer.byteLength(JSON.stringify(next)) > SEARCH_MAX_RESULT_BYTES - 256) {
      stop('byte-limit');
      return;
    }
    if (typeof row === 'string') result.files.push(row);
    else result.entries.push(row);
  };
  const accept = async (line: string) => {
    if (!line) return;
    let event: RipgrepEvent;
    try {
      event = JSON.parse(line) as RipgrepEvent;
    } catch {
      throw new FileSearchError('search-io-failed');
    }
    if (event.type === 'summary') return;
    const path = resolve(root, readJsonText(event.data.path));
    if (!searchInside(root, path) || (target.kind === 'file' && !sameSearchPath(path, target.path)))
      throw new FileSearchError('search-path-changed');
    if (event.type === 'begin') {
      const info = await inspectSearchEntry(root, path);
      if (!info.isFile()) throw new FileSearchError('search-invalid-target');
      current = {
        path,
        display: displaySearchPath(scope.workspaceRoot, path),
        count: 0,
        rows: [],
        rowsBytes: 0,
        candidates: 0,
        overflow: false,
        mtimeMs: info.mtimeMs,
        size: info.size,
        binary: false,
        included: !matchesPath || matchesPath(relative(root, path).replaceAll('\\', '/')),
      };
    } else if (event.type === 'match' || event.type === 'context') {
      if (!current || !sameSearchPath(current.path, path))
        throw new FileSearchError('search-io-failed');
      if (event.type === 'match') current.count++;
      if (mode !== 'content' || !current.included) return;
      const text = readJsonText(event.data.lines).replace(/\r?\n$/, '');
      current.binary ||= text.includes('\0');
      current.candidates++;
      if (totalEntries + current.candidates <= offset) return;
      const row = {
        path: current.display,
        lineNumber: event.data.line_number!,
        text,
        isContext: event.type === 'context',
      };
      const bytes = Buffer.byteLength(JSON.stringify(row));
      if (
        current.rows.length >= limit + 1 ||
        current.rowsBytes + bytes > SEARCH_MAX_RESULT_BYTES - 512
      ) {
        current.overflow = true;
        return;
      }
      current.rows.push(row);
      current.rowsBytes += bytes;
    } else if (event.type === 'end') {
      if (!current || !sameSearchPath(current.path, path))
        throw new FileSearchError('search-io-failed');
      const info = await inspectSearchEntry(root, path);
      if (info.size !== current.size || info.mtimeMs !== current.mtimeMs)
        throw new FileSearchError('search-path-changed');
      if (
        current.included &&
        event.data.binary_offset == null &&
        !current.binary &&
        current.count > 0
      ) {
        result.observedMatches += current.count;
        if (mode === 'files_with_matches') take(current.display);
        else if (mode === 'count') take({ path: current.display, count: current.count });
        else {
          totalEntries += Math.min(current.candidates, Math.max(0, offset - totalEntries));
          for (const row of current.rows) {
            if (stopReason) break;
            take(row);
          }
          if (current.overflow && !stopReason) stop('byte-limit');
        }
      }
      current = undefined;
    }
  };
  const decoder = new StringDecoder('utf8');
  let discardingExcludedLine = false;
  try {
    for await (const chunk of child.stdout) {
      if (stopReason) break;
      let text = decoder.write(chunk as Buffer);
      if (discardingExcludedLine) {
        const end = text.indexOf('\n');
        if (end < 0) continue;
        text = text.slice(end + 1);
        discardingExcludedLine = false;
      }
      pending += text;
      let end: number;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        if (Buffer.byteLength(line) > 256 * 1024) {
          if (current?.included === false) continue;
          stop('byte-limit');
          break;
        }
        await accept(line);
        if (stopReason) break;
      }
      if (Buffer.byteLength(pending) > 256 * 1024) {
        if (current?.included === false) {
          pending = '';
          discardingExcludedLine = true;
        } else stop('byte-limit');
      }
      if (stopReason) break;
    }
    if (!stopReason) {
      pending += decoder.end();
      if (pending.trim()) await accept(pending);
    }
  } catch (error) {
    failure = error;
    child.kill();
    escalation ??= setTimeout(() => child.kill('SIGKILL'), 500);
  }
  let exit: { code: number | null; signal: NodeJS.Signals | null };
  try {
    exit = await closed.promise;
  } finally {
    clearTimeout(timer);
    clearTimeout(escalation);
    scope.signal.removeEventListener('abort', cancel);
  }
  if (failure) throw searchFailure(failure);
  if (scope.signal.aborted || stopReason === 'cancelled')
    throw new FileSearchError('search-cancelled');
  if (stopReason) {
    if (stopReason === 'time-limit' && result.files.length + result.entries.length === 0)
      throw new FileSearchError('search-timeout');
    result.scanComplete = false;
    result.truncated = true;
    result.truncationReason = stopReason;
  } else if (exit.code !== 0 && exit.code !== 1) {
    throw new FileSearchError(
      /regex|pattern|escape/i.test(stderr)
        ? 'search-invalid-pattern'
        : /permission denied|access is denied/i.test(stderr)
          ? 'search-permission-denied'
          : 'search-io-failed',
    );
  }
  if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
  await inspectSearchEntry(root, target.path);
  return grepResultSchema.parse(result);
}
