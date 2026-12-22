import { packWebCatalog } from '../src/shared/games/limea-world/web-directory.ts';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { format, resolveConfig } from 'prettier';
import { readWorldSites } from './world-sites.ts';
import { openPack, packHeader } from '../src/shared/games/limea-world/pack-format.ts';

const args = process.argv.slice(2);
const root = realpathSync(
  resolve(args.find((arg) => !arg.startsWith('--')) ?? '../LimeA-World-Content'),
);
const lock = 'src/shared/games/limea-world/pack-lock.ts';
const version = JSON.parse(readFileSync(resolve(root, 'index.json'), 'utf8')).version;
if (!Number.isSafeInteger(version) || version < 1) throw new Error('Invalid content version');
const files = new Map<string, Buffer>();
const add = (key: string, data: string | Buffer) => {
  if (files.has(key)) throw new Error('Duplicate entry: ' + key);
  files.set(key, Buffer.from(data));
};
function read(path: string) {
  const file = realpathSync(resolve(root, path));
  if (!file.startsWith(root + sep)) throw new Error('Bad content path: ' + path);
  return readFileSync(file);
}

const art = readdirSync(resolve(root, 'art'), { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.(webp|svg)$/.test(name))
  .map((name) => name.replaceAll('\\', '/'))
  .sort();
for (const name of art) {
  const path = 'art/' + name;
  const data = read(path);
  add(path, name.endsWith('.svg') ? data.toString().replace(/\r\n?/g, '\n') : data);
}
const ids = new Set<string>();
for (const site of ['blibili', 'douying', 'forum', 'notes', 'zhihu', 'comments']) {
  const path = 'platforms/' + site + '.json';
  const data = JSON.parse(read(path).toString('utf8'), (_key, value: unknown) => {
    if (
      typeof value === 'string' &&
      value.startsWith('art:') &&
      !files.has('art/' + value.slice(4))
    )
      throw new Error('Missing art: ' + value);
    return value;
  });
  if (site !== 'comments') {
    if (!Array.isArray(data) || !data.length) throw new Error('Invalid platform: ' + site);
    for (const entry of data) {
      if (!/^guide-\d+$/.test(entry.id) || ids.has(entry.id) || typeof entry.title !== 'string')
        throw new Error('Invalid post in ' + path);
      ids.add(entry.id);
    }
  }
  add(path, JSON.stringify(data));
}
const pages = readWorldSites(root);
if (!pages.length) throw new Error('No sites');
const enrolled = new Set(pages.map((site) => site.id));
for (const dir of readdirSync(resolve(root, 'sites'), { withFileTypes: true })) {
  if (dir.isDirectory() && !enrolled.has(dir.name))
    throw new Error('Unregistered site: ' + dir.name);
}
for (const { id, page, pictures } of pages) {
  add('sites/' + id + '/index.html', page);
  for (const [path, bytes] of pictures) add('sites/' + id + '/' + path, bytes);
}
add('directory.json', JSON.stringify(pages.map(({ id, info }) => ({ id, ...info }))));
const header = packHeader(Array.from(files, ([path, data]) => [path, data.length]));
const bytes = Buffer.concat([header, ...files.values()]);
const identity = {
  version,
  bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  sites: pages.length,
  posts: ids.size,
};
const { files: verified } = await openPack(new Blob([bytes]), identity);
const catalogSha256 = createHash('sha256')
  .update(await packWebCatalog(verified))
  .digest('hex');
const scripts = [...new Set(pages.map(({ hash }) => hash))].sort();
const source = await format(
  '// 由 pnpm build:world-pack --update-lock 生成。只在审核资源和脚本后更新。\n' +
    'export const worldPack = ' +
    JSON.stringify({ ...identity, catalogSha256 }) +
    ' as const;\n' +
    'export const worldScripts = ' +
    JSON.stringify(scripts) +
    ' as const;\n',
  { ...(await resolveConfig(lock)), filepath: lock },
);
if (args.includes('--update-lock')) writeFileSync(lock, source);
else if (readFileSync(lock, 'utf8').replaceAll('\r\n', '\n') !== source.replaceAll('\r\n', '\n'))
  throw new Error('资源与许可清单不同，请核对资源后显式更新清单。');
const dest = resolve(root, 'dist', 'LimeA-World-' + version + '.limeaworld');
mkdirSync(resolve(root, 'dist'), { recursive: true });
writeFileSync(dest, bytes);
console.log(dest, identity);
