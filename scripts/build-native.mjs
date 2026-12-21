import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const name = process.argv[2];
if (!['file-diff', 'workspace-search', 'world-search'].includes(name))
  throw new Error('Unknown Rust module');
const target = resolve('node_modules/.cache/limea-native');
const stem = 'limea_' + name.replaceAll('-', '_');
const library = {
  win32: stem + '.dll',
  linux: 'lib' + stem + '.so',
  darwin: 'lib' + stem + '.dylib',
}[process.platform];
if (!library) throw new Error('Unsupported native build platform: ' + process.platform);
execFileSync(
  'cargo',
  [
    'build',
    '--release',
    '--locked',
    '--manifest-path',
    'native/' + name + '/Cargo.toml',
    '--target-dir',
    target,
  ],
  { stdio: 'inherit', windowsHide: true },
);

const dir = resolve('out/native');
mkdirSync(dir, { recursive: true });
const binary = join(dir, 'limea-' + name + '.node');
const compiled = readFileSync(join(target, 'release', library));
// Repeated test builds can share the same binary, even when loaded on Windows.
if (!existsSync(binary) || !readFileSync(binary).equals(compiled)) writeFileSync(binary, compiled);
const engine = createRequire(import.meta.url)(binary);
if (name === 'world-search') {
  const index = new engine.WorldIndex();
  const rows = await index.search([0, 1], ['潮汐交通', '青柠咖啡'], ['咖啡']);
  if (rows.length !== 1 || rows[0] !== 1) throw new Error('Invalid world search binary');
} else if (name === 'workspace-search') {
  const index = new engine.NameIndex();
  index.append('file.TS', 'file.ts');
  const matches = await index.query().search('ts', '');
  const walk = new engine.DirectoryWalk(dir, []);
  const batch = await walk.read();
  walk.cancel();
  if (matches[0] !== 'file.TS' || !batch.entries.some((item) => item.kind === 'file'))
    throw new Error('Invalid workspace search binary');
} else {
  const card = engine.diff('a\n', 'b\n', false, 0, 0, 500);
  const preview = await engine.preview('a\n', 'b\n', 120, 200);
  if (card?.added !== 1 || card.removed !== 1 || preview?.hunks[0]?.lines.join() !== '-a,+b') {
    throw new Error('Invalid file diff binary');
  }
}
