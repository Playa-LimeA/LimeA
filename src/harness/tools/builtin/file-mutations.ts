import { fileDiffPreview } from '../../../native/file-diff.ts';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { FileMutationStore } from '../../ports/file-reader.ts';
import { FileReadError } from '../../ports/file-reader.ts';
import type { BeginFileChange, FileChangeRecorder } from '../../ports/file-change-recorder.ts';
import type { ToolScope } from '../../ports/tool.ts';
import { reduceToolResultModelView } from '../../../shared/contracts/tools/model-view.ts';
import {
  FILE_MUTATION_MAX_BYTES,
  editInputSchema,
  editInputSchemaForLanguage,
  fileMutationResultSchema,
  writeInputSchema,
  writeInputSchemaForLanguage,
  type FileMutationResult,
} from '../../../shared/contracts/tools/file-mutation.ts';
import type { LatestReadSnapshot, ReadResult } from '../../../shared/contracts/tools/read.ts';
import { READ_MAX_SCAN_BYTES } from '../../../shared/contracts/tools/read.ts';

function pathMatches(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** 展示用路径：工作区内给相对路径，工作区外保留绝对路径。 */
function displayPath(workspaceRoot: string, absolutePath: string): string {
  const relativePath = relative(resolve(workspaceRoot), resolve(absolutePath));
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath))
    return absolutePath;
  return relativePath.split(sep).join('/');
}

const FILE_DIFF_PREVIEW_MAX_LINES = 120;
const FILE_DIFF_PREVIEW_MAX_BYTES = 4_000;
const FILE_DIFF_PREVIEW_MAX_LINE_CHARS = 512;

function formatHunkRange(start: number, count: number): string {
  return count === 1 ? String(start) : `${start},${count}`;
}

async function buildFileMutationDiff(
  before: string,
  after: string,
): Promise<
  | {
      lineChanges: NonNullable<FileMutationResult['lineChanges']>;
      diffPreview?: NonNullable<FileMutationResult['diffPreview']>;
    }
  | undefined
> {
  // A replace_all expansion can exceed the write budget. Avoid an extra
  // native copy and let the writer report the usual file-write-too-large.
  if (after.length > FILE_MUTATION_MAX_BYTES) return undefined;
  const patch = await fileDiffPreview(before, after, FILE_DIFF_PREVIEW_MAX_LINES);
  if (!patch) return undefined;

  const lines: NonNullable<FileMutationResult['diffPreview']>['lines'] = [];
  let truncated = patch.truncated;
  let acceptingLines = true;
  const append = (
    kind: NonNullable<FileMutationResult['diffPreview']>['lines'][number]['kind'],
    lineNumber: number | null,
    value: string,
  ) => {
    if (!acceptingLines) return;
    const text =
      value.length > FILE_DIFF_PREVIEW_MAX_LINE_CHARS
        ? `${value.slice(0, FILE_DIFF_PREVIEW_MAX_LINE_CHARS - 1)}…`
        : value;
    if (text !== value) truncated = true;
    const next = [...lines, { kind, lineNumber, text }];
    if (
      next.length > FILE_DIFF_PREVIEW_MAX_LINES ||
      Buffer.byteLength(JSON.stringify({ lines: next, truncated: true })) >
        FILE_DIFF_PREVIEW_MAX_BYTES
    ) {
      truncated = true;
      acceptingLines = false;
      return;
    }
    lines.push({ kind, lineNumber, text });
  };

  for (const hunk of patch.hunks) {
    append(
      'hunk',
      null,
      `@@ -${formatHunkRange(hunk.oldStart, hunk.oldLines)} +${formatHunkRange(hunk.newStart, hunk.newLines)} @@`,
    );
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    for (const patchLine of hunk.lines) {
      if (patchLine.startsWith('\\ ')) {
        append('meta', null, patchLine.slice(2));
      } else if (patchLine.startsWith('-')) {
        append('removed', oldLine++, patchLine.slice(1).replace(/\r?\n$/, ''));
      } else if (patchLine.startsWith('+')) {
        append('added', newLine++, patchLine.slice(1).replace(/\r?\n$/, ''));
      } else if (patchLine.startsWith(' ')) {
        append('context', newLine, patchLine.slice(1).replace(/\r?\n$/, ''));
        oldLine++;
        newLine++;
      }
    }
  }

  return {
    lineChanges: { added: patch.added, removed: patch.removed },
    ...(lines.length > 0 ? { diffPreview: { lines, truncated } } : {}),
  };
}

function readContent(result: ReadResult): string {
  return result.content.replace(/(^|\n)\d+\t/g, '$1');
}

function readPageModelViewVisible(snapshot: LatestReadSnapshot): boolean {
  if (snapshot.modelViewVisible !== undefined) return snapshot.modelViewVisible;
  return !reduceToolResultModelView({ toolName: 'Read', rawResult: snapshot }).truncated;
}

function requireFreshRead(
  snapshot: LatestReadSnapshot | null | undefined,
  path: string,
  requireFull: boolean,
): LatestReadSnapshot {
  if (!snapshot) throw new FileReadError('file-read-required');
  if (!pathMatches(snapshot.filePath, path)) throw new FileReadError('file-read-required');
  if (!snapshot.revision)
    throw new FileReadError(
      snapshot.sizeBytes > READ_MAX_SCAN_BYTES
        ? 'file-read-version-unavailable'
        : 'file-read-legacy',
    );
  if (requireFull) {
    if (snapshot.modelViewComplete !== undefined) {
      if (!snapshot.modelViewComplete) throw new FileReadError('file-read-partial');
    } else if (
      snapshot.truncated ||
      snapshot.isPartialView ||
      snapshot.startLine !== 1 ||
      !readPageModelViewVisible(snapshot)
    ) {
      throw new FileReadError('file-read-partial');
    }
  }
  return snapshot;
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n/g, '\n');
}

function replaceExact(content: string, oldString: string, newString: string, all: boolean) {
  let count = 0;
  let result = '';
  let cursor = 0;
  while (cursor <= content.length - oldString.length) {
    const next = content.indexOf(oldString, cursor);
    if (next < 0) break;
    count++;
    if (!all && count > 1) return { count, content };
    result += content.slice(cursor, next) + newString;
    cursor = next + oldString.length;
  }
  if (count === 0) return { count, content };
  return { count, content: result + content.slice(cursor) };
}

function changeContext(
  scope: ToolScope,
): Pick<
  BeginFileChange,
  'sessionId' | 'runId' | 'messageId' | 'executionId' | 'stepId' | 'workspaceRoot'
> {
  const { sessionId, runId, messageId, executionId, stepId, workspaceRoot } = scope;
  if (!sessionId || !runId || !messageId || !executionId || !stepId || !workspaceRoot)
    throw new FileReadError('file-change-record-failed');
  return { sessionId, runId, messageId, executionId, stepId, workspaceRoot };
}

/** 先记意图、再写盘、最后确认；任何记录步骤失败都不让写入变得不可追溯。 */
async function writeWithChange(
  recorder: FileChangeRecorder | undefined,
  scope: ToolScope,
  change: Omit<
    BeginFileChange,
    'sessionId' | 'runId' | 'messageId' | 'executionId' | 'stepId' | 'workspaceRoot'
  >,
  write: () => Promise<{ filePath: string; bytesWritten: number }>,
): Promise<{ filePath: string; bytesWritten: number }> {
  // The asynchronous preview can finish after cancellation. Do not start a new intent.
  if (scope.signal.aborted) throw new FileReadError('file-write-cancelled');
  if (!recorder) return write();
  const { changeId } = await recorder.begin({ ...changeContext(scope), ...change });
  let written: { filePath: string; bytesWritten: number };
  try {
    written = await write();
  } catch (error) {
    // 原子写保证失败时目标文件未被我们改动，直接标记未生效，不再查盘。
    await recorder.abandon(changeId).catch(() => undefined);
    throw error;
  }
  // 文件已落盘；核对失败不影响工具结果，保持 intent 交给启动核对收敛。
  await recorder.commit(changeId, written.filePath).catch(() => undefined);
  return written;
}

export function createEditTool(files: FileMutationStore, recorder?: FileChangeRecorder) {
  return {
    name: 'Edit' as const,
    description:
      'Replace an exact text block in a file. Read the target file in this conversation first, and choose old_string from the content returned by Read. The match is case-sensitive and must be unique; set replace_all to true only when every occurrence should change. Edit does not create files. Use Write to create a file or replace its full contents. The file must not have changed since Read.',
    descriptionByLanguage: {
      'zh-CN':
        '替换文件中的精确文本块。先在当前对话中 Read 目标文件，并从 Read 返回内容中选取 old_string。匹配区分大小写且必须唯一；仅当确实要替换所有匹配项时才设 replace_all=true。Edit 不创建文件；创建文件或整体替换内容请用 Write。文件自 Read 后必须未发生变化。',
    },
    inputSchema: editInputSchema,
    inputSchemaByLanguage: { 'zh-CN': editInputSchemaForLanguage('zh-CN') },
    async execute(value: unknown, scope: ToolScope) {
      const input = editInputSchema.parse(value);
      const path = scope.approvedFile ?? input.file_path;
      const read = requireFreshRead(scope.latestReadSnapshot, path, false);
      if (!readPageModelViewVisible(read)) throw new FileReadError('file-read-partial');
      if (!readContent(read).includes(normalizeLineEndings(input.old_string))) {
        throw new FileReadError(read.truncated ? 'file-read-partial' : 'file-match-not-found');
      }
      if (normalizeLineEndings(input.old_string) === normalizeLineEndings(input.new_string))
        throw new FileReadError('file-no-change');

      // 只解析一次：读取、记录与写入都使用同一个真实路径。
      const target = await files.resolve(path, scope);
      const current = await files.read(target.path, scope);
      if (!current) throw new FileReadError('read-file-missing');
      if (current.revision !== read.revision) throw new FileReadError('file-read-stale');
      const normalized = normalizeLineEndings(current.content);
      const oldString = normalizeLineEndings(input.old_string);
      const newString = normalizeLineEndings(input.new_string);
      const replaced = replaceExact(normalized, oldString, newString, input.replace_all ?? false);
      if (replaced.count === 0) throw new FileReadError('file-match-not-found');
      if (!input.replace_all && replaced.count > 1) throw new FileReadError('file-match-ambiguous');

      const lineEnding = current.content.includes('\r\n') ? '\r\n' : '\n';
      const content =
        lineEnding === '\n' ? replaced.content : replaced.content.replace(/\n/g, lineEnding);
      const diff = await buildFileMutationDiff(current.content, content);
      const written = await writeWithChange(
        recorder,
        scope,
        {
          path: displayPath(scope.workspaceRoot, target.path),
          absolutePath: target.path,
          existedBefore: true,
          beforeContent: current.content,
          beforeRevision: current.revision,
          afterContent: content,
          writeAdded: diff?.lineChanges.added ?? 0,
          writeDeleted: diff?.lineChanges.removed ?? 0,
        },
        () =>
          files.write(
            {
              path: target.path,
              content,
              expectedRevision: current.revision,
              resolvedPath: target.path,
            },
            scope,
          ),
      );
      return fileMutationResultSchema.parse({
        type: 'file-mutation',
        action: 'edited',
        filePath: written.filePath,
        bytesWritten: written.bytesWritten,
        replacements: replaced.count,
        ...(diff ? diff : {}),
      });
    },
  };
}

export function createWriteTool(files: FileMutationStore, recorder?: FileChangeRecorder) {
  return {
    name: 'Write' as const,
    description:
      'Create a new UTF-8 text file or replace the full contents of an existing file. Read an existing file fully in this conversation before overwriting it; the file must not have changed since Read. New files require an existing parent directory. Use Edit for partial changes. Symlink targets and binary files are not supported.',
    descriptionByLanguage: {
      'zh-CN':
        '创建 UTF-8 文本文件，或完整替换现有文件内容。覆盖已有文件前，先在当前对话中完整 Read 该文件；文件自 Read 后必须未发生变化。新文件的父目录必须已存在。只修改局部内容请用 Edit。不支持符号链接目标和二进制文件。',
    },
    inputSchema: writeInputSchema,
    inputSchemaByLanguage: { 'zh-CN': writeInputSchemaForLanguage('zh-CN') },
    async execute(value: unknown, scope: ToolScope) {
      const input = writeInputSchema.parse(value);
      const path = scope.approvedFile ?? input.file_path;
      const target = await files.resolve(path, scope);
      const current = await files.read(target.path, scope);
      let expectedRevision: string | null = null;
      let action: 'created' | 'overwritten' = 'created';
      if (current) {
        const read = requireFreshRead(scope.latestReadSnapshot, path, true);
        if (current.revision !== read.revision) throw new FileReadError('file-read-stale');
        if (current.content === input.content) throw new FileReadError('file-no-change');
        expectedRevision = read.revision;
        action = 'overwritten';
      } else if (scope.latestReadSnapshot) {
        throw new FileReadError('file-read-stale');
      }
      const diff = await buildFileMutationDiff(current?.content ?? '', input.content);
      const written = await writeWithChange(
        recorder,
        scope,
        {
          path: displayPath(scope.workspaceRoot, target.path),
          absolutePath: target.path,
          existedBefore: current !== null,
          beforeContent: current?.content ?? null,
          beforeRevision: current?.revision ?? null,
          afterContent: input.content,
          writeAdded: diff?.lineChanges.added ?? 0,
          writeDeleted: diff?.lineChanges.removed ?? 0,
        },
        () =>
          files.write(
            {
              path: target.path,
              content: input.content,
              expectedRevision,
              resolvedPath: target.path,
            },
            scope,
          ),
      );
      return fileMutationResultSchema.parse({
        type: 'file-mutation',
        action,
        filePath: written.filePath,
        bytesWritten: written.bytesWritten,
        ...(diff ? diff : {}),
      });
    },
  };
}
