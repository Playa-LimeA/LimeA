import { createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileChangeDiffHunk } from '../shared/contracts/file-change-diff.ts';

interface Patch {
  added: number;
  removed: number;
  hunks: FileChangeDiffHunk[];
  truncated: boolean;
}

interface FileDiffEngine {
  diff(
    before: string,
    after: string,
    ignoreWhitespace: boolean,
    maxLines: number,
    maxBytes: number,
    timeoutMs: number,
  ): Patch | null;
  preview(
    before: string,
    after: string,
    maxLines: number,
    timeoutMs: number,
  ): Promise<Patch | null>;
}

let engine: FileDiffEngine | undefined;

function load() {
  if (engine) return engine;
  // Source, tsc's out/{storage,execution}/native and Electron's out/main[/chunks].
  // Never resolve a native library from the user's workspace or current directory.
  const url = import.meta.url;
  const dir = dirname(fileURLToPath(url)).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
  const out = url.endsWith('.ts')
    ? resolve(dir, '../../out')
    : resolve(dir, basename(dir) === 'main' ? '..' : '../..');
  const binary = resolve(out, 'native/limea-file-diff.node');
  engine = createRequire(url)(binary) as FileDiffEngine;
  return engine;
}

/** Runs only in the existing database worker. Zero lines requests counts alone. */
export function fileDiff(
  before: string,
  after: string,
  options: { ignoreWhitespace: boolean; maxLines: number; maxBytes: number } | null,
  timeoutMs = 500,
) {
  try {
    return load().diff(
      before,
      after,
      options?.ignoreWhitespace ?? false,
      options?.maxLines ?? 0,
      options?.maxBytes ?? 0,
      timeoutMs,
    );
  } catch {
    return null;
  }
}

/** The tool can still write when the optional preview fails. */
export async function fileDiffPreview(
  before: string,
  after: string,
  maxLines: number,
  timeoutMs = 200,
) {
  try {
    return await load().preview(before, after, maxLines, timeoutMs);
  } catch {
    return null;
  }
}
