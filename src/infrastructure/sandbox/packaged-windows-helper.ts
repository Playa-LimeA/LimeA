import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { windowsPeIdentity } from './windows-pe-identity.ts';

const run = promisify(execFile);

// Pin the image and each parent without delete sharing while checking the
// image identity and starting the child, so the checked name stays bound.
function pinImage(path: string): () => void {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi').default;
  const kernel = koffi.load('kernel32.dll');
  const open = kernel.func(
    'void *CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)',
  );
  const close = kernel.func('bool CloseHandle(void *)');
  const info = kernel.func('bool GetFileInformationByHandleEx(void *, int, void *, uint32_t)');
  const handles: unknown[] = [];
  const release = () => {
    for (const handle of handles.reverse()) close(handle);
  };
  const root = win32.parse(path).root;
  if (!/^[a-z]:\\$/i.test(root)) throw new Error('expected a local drive path');
  const segments = ['', ...path.slice(root.length).split('\\')];
  let location = root;
  try {
    for (const [i, segment] of segments.entries()) {
      location = win32.join(location, segment);
      const directory = i < segments.length - 1;
      const handle: unknown = open(
        location,
        directory ? 0x80 : 0x80000000,
        directory ? 3 : 1,
        null,
        3,
        directory ? 0x02200000 : 0x00200000,
        null,
      );
      if (!handle || koffi.address(handle) === 0xffffffffffffffffn)
        throw new Error('could not pin sandbox deployer path');
      handles.push(handle);
      const attributes = Buffer.alloc(8);
      if (!info(handle, 9, attributes, attributes.length))
        throw new Error('could not inspect sandbox deployer path');
      const flags = attributes.readUInt32LE();
      if (flags & 0x400 || Boolean(flags & 0x10) !== directory)
        throw new Error('unexpected sandbox deployer path type');
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export function createPackagedWindowsSandboxHelper(deployerPath: string, expectedIdentity: string) {
  const invoke = async (argument: '--verify' | '--deploy-and-install') => {
    const release = pinImage(deployerPath);
    try {
      const image = await readFile(deployerPath);
      try {
        if (windowsPeIdentity(image) !== expectedIdentity)
          throw new Error('deployer image mismatch');
      } catch (error) {
        throw new Error('sandbox-deployer-untrusted', { cause: error });
      }
      return await run(deployerPath, [argument], {
        windowsHide: true,
        ...(argument === '--verify' ? { timeout: 15_000 } : {}),
      });
    } finally {
      release();
    }
  };
  const untrusted = (error: unknown) =>
    error instanceof Error && error.message === 'sandbox-deployer-untrusted';
  const resolve = async (): Promise<string | null> => {
    try {
      const { stdout } = await invoke('--verify');
      const path = stdout.trimEnd();
      if (
        !win32.isAbsolute(path) ||
        !path.endsWith('\\srt-win.exe') ||
        /[\r\n]/.test(path) ||
        path.includes('\0')
      )
        throw new Error('invalid helper path');
      return path;
    } catch (error) {
      if ((error as { code?: number }).code === 20) return null;
      if (untrusted(error)) throw error;
      throw new Error('sandbox-helper-unavailable', { cause: error });
    }
  };
  return {
    resolve,
    async requirePath() {
      const path = await resolve();
      if (path === null) throw new Error('sandbox-helper-unavailable');
      return path;
    },
    async deploy(): Promise<boolean> {
      try {
        // The deployer owns the OS consent and waits for its elevated copy to exit.
        await invoke('--deploy-and-install');
        return true;
      } catch (error) {
        const code = (error as { code?: number }).code;
        if (code === 10) return false;
        if (untrusted(error)) throw error;
        if (code === 22) throw new Error('sandbox-deployment-busy', { cause: error });
        if (code === 23) throw new Error('sandbox-deployment-timeout', { cause: error });
        throw new Error('sandbox-helper-deployment-failed', { cause: error });
      }
    },
  };
}
