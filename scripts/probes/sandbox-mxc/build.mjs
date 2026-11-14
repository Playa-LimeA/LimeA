// 原型用：在独立目录从固定源码构建候选 MXC 版本，不触碰正式构建缓存。
import { spawn } from 'node:child_process';
import { access, copyFile, mkdir, writeFile, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsBuildEnvironment } from '../../windows-build-environment.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const base = join(root, 'node_modules/.cache/limea-mxc-proto');
const source = join(base, 'source');
const require = createRequire(import.meta.url);
const run = (file, args, options = {}) =>
  new Promise((accept, reject) => {
    const child = spawn(file, args, { cwd: root, stdio: 'inherit', windowsHide: true, ...options });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? accept() : reject(new Error(`${file} ${code}`))));
  });
// 候选版本：MXC 1.0.1。源码缺失时检出到独立目录。
const candidate = 'fda29ac63bc306b7f97f3b86b4b63d44f7f40cf2';
if (
  !(await access(join(source, '.git')).then(
    () => true,
    () => false,
  ))
) {
  await mkdir(base, { recursive: true });
  await run('git', [
    'clone',
    '--filter=blob:none',
    '--no-checkout',
    'https://github.com/microsoft/mxc.git',
    source,
  ]);
  await run('git', ['checkout', '--detach', candidate], { cwd: source });
}
const commit = await new Promise((accept) => {
  const child = spawn('git', ['rev-parse', 'HEAD'], { cwd: source });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.on('close', () => accept(out.trim()));
});
const compilerManifest = require.resolve('@typescript/native/package.json');
const compiler = join(dirname(compilerManifest), require(compilerManifest).bin.tsc);
await run(process.execPath, [
  compiler,
  '-p',
  join(source, 'sdk/node/tsconfig.json'),
  '--outDir',
  join(base, 'sdk/dist'),
  '--typeRoots',
  join(root, 'node_modules/@types'),
]);
await copyFile(join(source, 'sdk/node/package.json'), join(base, 'sdk/package.json'));
const env = await windowsBuildEnvironment();
await run(
  'cargo',
  [
    'build',
    '--locked',
    '--manifest-path',
    join(source, 'src/Cargo.toml'),
    '-p',
    'mxc_ffi',
    '--release',
    '--no-default-features',
  ],
  { cwd: source, env },
);
await mkdir(join(base, 'native'), { recursive: true });
await copyFile(join(source, 'src/target/release/mxc_ffi.dll'), join(base, 'native/mxc_ffi.dll'));
const sha = createHash('sha256')
  .update(await readFile(join(base, 'native/mxc_ffi.dll')))
  .digest('hex');
await writeFile(
  join(base, 'native/build.json'),
  JSON.stringify({ commit, nativeSha256: sha }, null, 2) + '\n',
);
console.log('built', commit, sha);
