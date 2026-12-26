import { readFile, readdir } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { MXC_VERSION } from '../../shared/sandbox/mxc-version.ts';
import { CommandError } from '../../shared/contracts/commands.ts';
import type * as Mxc from '../../../node_modules/.cache/limea-mxc/sdk/dist/v1/index.js';

export type MxcSdk = typeof Mxc;
export type MxcRequest = Mxc.ContainerRequest;

/**
 * MXC SDK 模块加载时会执行 Windows 专用的 `whoami /user /fo csv /nh`。
 * 若当前进程 PATH 中 Git Bash / GNU coreutils 排在 System32 前面，GNU `whoami`
 * 会因不识别 `/user` 向 stderr 打印用法错误。加载模块期间临时将 System32 置顶后恢复。
 */
export async function withWindowsSystem32First<T>(
  run: () => Promise<T>,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<T> {
  if (platform !== 'win32') return run();
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  const systemRoot =
    Object.entries(env).find(([key]) => key.toLowerCase() === 'systemroot')?.[1] || 'C:\\Windows';
  const system32 = win32.join(systemRoot, 'System32');
  const previous = env[pathKey];
  const normalize = (value: string) =>
    value
      .trim()
      .replace(/[\\/]+$/, '')
      .toLowerCase();
  const first = previous
    ?.split(';')
    .map((entry) => entry.trim())
    .find(Boolean);
  if (first && normalize(first) === normalize(system32)) return run();
  env[pathKey] = previous ? `${system32};${previous}` : system32;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete env[pathKey];
    else env[pathKey] = previous;
  }
}
export async function loadMxcRuntime(resources: string): Promise<MxcSdk> {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new CommandError('PLATFORM_UNVERIFIED');
  const hash = async (path: string) =>
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  const native = join(resources, 'native').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
  try {
    const manifest = JSON.parse(await readFile(join(native, 'manifest.json'), 'utf8')) as {
      commit: string;
      contract: string;
      sdkSha256: string;
      nativeSha256: string;
      digestVersion: number;
    };
    if (
      manifest.commit !== MXC_VERSION.commit ||
      manifest.contract !== MXC_VERSION.contract ||
      manifest.digestVersion !== MXC_VERSION.digestVersion
    )
      throw new Error('version');
    if ((await hash(join(native, 'mxc_ffi.dll'))) !== manifest.nativeSha256)
      throw new Error('native digest');
    const files: string[] = [];
    const visit = async (directory: string): Promise<void> => {
      for (const item of await readdir(join(resources, 'sdk', directory), {
        withFileTypes: true,
      })) {
        const path = join(directory, item.name);
        if (item.isDirectory()) await visit(path);
        else if (item.name.endsWith('.js')) files.push(path);
      }
    };
    await visit('dist');
    const digest = createHash('sha256');
    for (const file of files.sort())
      digest.update(
        file.replaceAll('\\', '/') + '\0' + (await hash(join(resources, 'sdk', file))) + '\n',
      );
    if (digest.digest('hex') !== manifest.sdkSha256) throw new Error('SDK digest');
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError(
      'SANDBOX_RESOURCES_INVALID',
      'MXC 资源缺失、版本或摘要不匹配，请重新构建或安装',
    );
  }
  try {
    process.env['MXC_FFI_DIR'] = native;
    const sdk = await withWindowsSystem32First(
      () =>
        import(
          /* @vite-ignore */ pathToFileURL(join(resources, 'sdk/dist/v1/index.js')).href
        ) as Promise<MxcSdk>,
    );
    const facts = sdk.probe();
    if (
      facts.tier !== 'base-container' ||
      facts.needsDaclAugmentation ||
      facts.error ||
      !facts.probes.baseContainerSupportsDenyPaths ||
      !(
        facts.probes.baseContainerSupportsIdentitylessLoopbackProxy ||
        facts.probes.baseContainerSupportsIngressHostLoopbackAllow
      )
    ) {
      throw new CommandError(
        'SANDBOX_PLATFORM_UNSUPPORTED',
        '当前 Windows 不具备已验证的 MXC 文件与代理隔离能力',
      );
    }
    return sdk;
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError(
      'SANDBOX_PLATFORM_UNSUPPORTED',
      '当前 Windows 不具备已验证的 MXC 文件与代理隔离能力',
    );
  }
}
