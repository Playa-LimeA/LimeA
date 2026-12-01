import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { CommandError } from '../../shared/contracts/commands.ts';

export async function verifiedWindowsNativeResource(
  directory: string,
  executable: string,
  manifestName: string,
): Promise<string> {
  const root = directory.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
  const file = join(root, executable);
  const manifest = JSON.parse(await readFile(join(root, manifestName), 'utf8')) as {
    version: number;
    sha256: string;
  };
  const hash = createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
  if (manifest.version !== 1 || hash !== manifest.sha256) throw new Error('native-digest');
  return file;
}

export async function consoleLauncher(directory: string): Promise<string> {
  try {
    return await verifiedWindowsNativeResource(directory, 'console-launch.exe', 'manifest.json');
  } catch {
    throw new CommandError(
      'COMMAND_NATIVE_RESOURCES_INVALID',
      '命令原生资源缺失或摘要不匹配，请重新构建或安装',
    );
  }
}
