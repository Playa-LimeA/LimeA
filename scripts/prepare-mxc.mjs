import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir, copyFile, readdir, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { MXC_VERSION as pin } from '../src/shared/sandbox/mxc-version.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cache = join(root, 'node_modules/.cache/limea-mxc');
const source = process.env.LIMEA_MXC_SOURCE
  ? resolve(process.env.LIMEA_MXC_SOURCE)
  : join(cache, 'source');
const require = createRequire(import.meta.url);
const sdk = join(cache, 'sdk');
const sdkOnly = process.argv.includes('--sdk-only');

function run(file, args, options = {}) {
  return new Promise((accept, reject) => {
    const child = spawn(file, args, {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'inherit'],
      ...options,
    });
    let output = '';
    child.stdout.on('data', (data) => {
      output += data;
      if (options.print) process.stdout.write(data);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? accept(output.trim()) : reject(new Error(`${file} failed (${code})`)),
    );
  });
}
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const hash = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
async function sdkDigest() {
  const files = [];
  async function visit(directory) {
    for (const entry of await readdir(join(sdk, directory), { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.name.endsWith('.js')) files.push(path);
    }
  }
  await visit('dist');
  const digest = createHash('sha256');
  for (const file of files.sort())
    digest.update(file.replaceAll('\\', '/') + '\0' + (await hash(join(sdk, file))) + '\n');
  return digest.digest('hex');
}
await mkdir(cache, { recursive: true });
// 已构建的同版本资源可离线复用；摘要不符时仍进入源码核对与失败路径。
try {
  const stamp = JSON.parse(await readFile(join(sdk, 'limea-source.json'), 'utf8'));
  if (stamp.commit === pin.commit && stamp.sdkSha256 === (await sdkDigest())) {
    if (sdkOnly || process.platform !== 'win32') {
      console.log('MXC SDK resources verified');
      process.exit(0);
    }
    const native = join(cache, 'win32-x64');
    const manifest = JSON.parse(await readFile(join(native, 'manifest.json'), 'utf8'));
    if (
      process.arch === pin.architecture &&
      manifest.commit === pin.commit &&
      manifest.sdkSha256 === stamp.sdkSha256 &&
      manifest.nativeSha256 === (await hash(join(native, 'mxc_ffi.dll')))
    ) {
      console.log('MXC native resources verified');
      process.exit(0);
    }
  }
} catch {
  /* 首次安装或资源不完整时从固定源码构建。 */
}
if (!(await exists(join(source, '.git')))) {
  if (process.env.LIMEA_MXC_SOURCE)
    throw new Error('LIMEA_MXC_SOURCE must name a Git checkout at the pinned commit');
  await run('git', ['clone', '--filter=blob:none', '--no-checkout', pin.repository, source], {
    print: true,
  });
  await run('git', ['checkout', '--detach', pin.commit], { cwd: source, print: true });
}
if ((await run('git', ['rev-parse', 'HEAD'], { cwd: source })) !== pin.commit)
  throw new Error('MXC source commit does not match src/shared/sandbox/mxc-version.ts');
if (
  await run(
    'git',
    ['status', '--porcelain', '--untracked-files=no', '--', 'src', pin.sdkDirectory],
    { cwd: source },
  )
)
  throw new Error('MXC upstream sources are modified');
const sdkVersionFile = join(sdk, 'limea-source.json');
await mkdir(sdk, { recursive: true });
await copyFile(join(source, pin.sdkDirectory, 'package.json'), join(sdk, 'package.json'));
await copyFile(join(source, 'LICENSE.md'), join(sdk, 'LICENSE.md'));
let previous;
try {
  previous = JSON.parse(await readFile(sdkVersionFile, 'utf8'));
} catch {}
if (
  previous?.commit !== pin.commit ||
  previous?.digestVersion !== pin.digestVersion ||
  !(await exists(join(sdk, 'dist/v1/index.js')))
) {
  // 编译上游接口，不复制或修改它的实现。输出在本应用安装的依赖目录中。
  const compilerManifest = require.resolve('@typescript/native/package.json');
  const compiler = join(dirname(compilerManifest), require(compilerManifest).bin.tsc);
  await run(
    process.execPath,
    [
      compiler,
      '-p',
      join(source, pin.sdkDirectory, 'tsconfig.json'),
      '--outDir',
      join(sdk, 'dist'),
      '--typeRoots',
      join(root, 'node_modules/@types'),
    ],
    { print: true },
  );
  await writeFile(
    sdkVersionFile,
    JSON.stringify({ ...pin, sdkSha256: await sdkDigest() }, null, 2) + '\n',
  );
}
const sdkSha256 = await sdkDigest();
const sdkStamp = JSON.parse(await readFile(sdkVersionFile, 'utf8'));
if (sdkStamp.sdkSha256 !== sdkSha256)
  throw new Error('MXC SDK output changed; rebuild it from the pinned source');
if (sdkOnly || process.platform !== 'win32') {
  console.log(`MXC SDK prepared: ${pin.commit}`);
} else {
  if (process.arch !== pin.architecture)
    throw new Error('MXC native build is currently verified only on Windows x64');
  const artifacts = join(cache, 'win32-x64');
  const manifestFile = join(artifacts, 'manifest.json');
  let artifact;
  try {
    artifact = JSON.parse(await readFile(manifestFile, 'utf8'));
  } catch {}
  if (
    artifact?.commit === pin.commit &&
    artifact.sdkSha256 === sdkSha256 &&
    (await exists(join(artifacts, 'mxc_ffi.dll'))) &&
    artifact.nativeSha256 === (await hash(join(artifacts, 'mxc_ffi.dll')))
  ) {
    console.log('MXC native resources verified');
  } else {
    const env = { ...process.env };
    if (!env.VCToolsInstallDir) {
      const base = join(
        env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)',
        'Microsoft Visual Studio',
      );
      const candidates = [];
      for (const year of ['2026', '2022', '2019'])
        for (const edition of ['BuildTools', 'Community', 'Professional', 'Enterprise']) {
          const tools = join(base, year, edition, 'VC/Tools/MSVC');
          if (await exists(tools))
            for (const version of (await readdir(tools)).sort().reverse())
              candidates.push(join(tools, version));
        }
      env.VCToolsInstallDir = candidates[0];
    }
    const vc = env.VCToolsInstallDir;
    const kit =
      env.WindowsSdkDir ??
      join(env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Windows Kits/10');
    if (!vc || !(await exists(join(vc, 'bin/Hostx64/x64/cl.exe'))))
      throw new Error('MXC needs Visual Studio C++ Build Tools; see docs/sandbox.md');
    const version =
      env.WindowsSDKVersion?.replace(/[\\/]$/, '') ??
      (await readdir(join(kit, 'Lib')))
        .filter((name) => /^10\./.test(name))
        .sort()
        .reverse()[0];
    if (!version) throw new Error('Windows SDK not found');
    const pathValue = process.env.PATH ?? '';
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.PATH = [join(vc, 'bin/Hostx64/x64'), join(kit, 'bin', version, 'x64'), pathValue].join(';');
    env.LIB = [
      join(vc, 'lib/x64'),
      join(kit, 'Lib', version, 'ucrt/x64'),
      join(kit, 'Lib', version, 'um/x64'),
    ].join(';');
    env.INCLUDE = [
      join(vc, 'include'),
      ...['ucrt', 'shared', 'um'].map((part) => join(kit, 'Include', version, part)),
    ].join(';');
    env.CC = join(vc, 'bin/Hostx64/x64/cl.exe');
    env.CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = join(vc, 'bin/Hostx64/x64/link.exe');
    await run(
      'cargo',
      [
        'build',
        '--locked',
        '--manifest-path',
        join(source, 'src/Cargo.toml'),
        '-p',
        pin.nativePackage,
        '--release',
        '--no-default-features',
      ],
      { cwd: source, env, print: true },
    );
    await mkdir(artifacts, { recursive: true });
    await copyFile(join(source, 'src/target/release/mxc_ffi.dll'), join(artifacts, 'mxc_ffi.dll'));
    await writeFile(
      manifestFile,
      JSON.stringify(
        { ...pin, sdkSha256, nativeSha256: await hash(join(artifacts, 'mxc_ffi.dll')) },
        null,
        2,
      ) + '\n',
    );
    console.log('MXC native resources prepared');
  }
}
