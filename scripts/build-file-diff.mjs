import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const target = resolve('node_modules/.cache/limea-file-diff');
const library = {
  win32: 'limea_file_diff.dll',
  linux: 'liblimea_file_diff.so',
  darwin: 'liblimea_file_diff.dylib',
}[process.platform];
if (!library) throw new Error('Unsupported file diff build platform: ' + process.platform);
execFileSync(
  'cargo',
  [
    'build',
    '--release',
    '--locked',
    '--manifest-path',
    'native/file-diff/Cargo.toml',
    '--target-dir',
    target,
  ],
  { stdio: 'inherit', windowsHide: true },
);

const dir = resolve('out/native');
mkdirSync(dir, { recursive: true });
const binary = join(dir, 'limea-file-diff.node');
const compiled = readFileSync(join(target, 'release', library));
// Repeated test builds can share the same binary, even when loaded on Windows.
if (!existsSync(binary) || !readFileSync(binary).equals(compiled)) writeFileSync(binary, compiled);
const engine = createRequire(import.meta.url)(binary);
const card = engine.diff('a\n', 'b\n', false, 0, 0, 500);
const preview = await engine.preview('a\n', 'b\n', 120, 200);
if (card?.added !== 1 || card.removed !== 1 || preview?.hunks[0]?.lines.join() !== '-a,+b') {
  throw new Error('Invalid file diff binary');
}
