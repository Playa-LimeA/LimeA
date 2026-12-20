import { createRequire } from 'node:module';

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const ERROR_INVALID_PARAMETER = 87;
const STILL_ACTIVE = 259;
const UNIX_EPOCH_FILETIME = 116444736000000000n;
const MAX_WIN32_PID = 0xffffffff;
const FILETIME_PATTERN = /^[1-9]\d{0,18}$/;

export type WindowsProcessState =
  | { status: 'gone' }
  | { status: 'alive'; creationTimeMs: number; creationFileTime: string }
  | { status: 'unknown' };

export type WindowsProcessProbe = (
  pid: number,
) => Promise<WindowsProcessState> | WindowsProcessState;

interface Kernel32ProbeBindings {
  setLastError: (code: number) => void;
  getLastError: () => number;
  openProcess: (access: number, inherit: number, pid: number) => unknown;
  getExitCodeProcess: (handle: unknown, exitCode: Buffer) => number;
  getProcessTimes: (
    handle: unknown,
    creation: Buffer,
    exit: Buffer,
    kernel: Buffer,
    user: Buffer,
  ) => number;
  closeHandle: (handle: unknown) => number;
}

let cachedBindings: Kernel32ProbeBindings | null | undefined;

function loadProbeBindings(): Kernel32ProbeBindings | null {
  if (cachedBindings !== undefined) return cachedBindings;
  if (process.platform !== 'win32') {
    cachedBindings = null;
    return null;
  }
  try {
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi').default;
    const kernel32 = koffi.load('kernel32.dll');
    cachedBindings = {
      setLastError: kernel32.func(
        'void SetLastError(uint32_t)',
      ) as Kernel32ProbeBindings['setLastError'],
      getLastError: kernel32.func(
        'uint32_t GetLastError()',
      ) as Kernel32ProbeBindings['getLastError'],
      openProcess: kernel32.func(
        'void *OpenProcess(uint32_t, int32_t, uint32_t)',
      ) as Kernel32ProbeBindings['openProcess'],
      getExitCodeProcess: kernel32.func(
        'int32_t GetExitCodeProcess(void *, void *)',
      ) as Kernel32ProbeBindings['getExitCodeProcess'],
      getProcessTimes: kernel32.func(
        'int32_t GetProcessTimes(void *, void *, void *, void *, void *)',
      ) as Kernel32ProbeBindings['getProcessTimes'],
      closeHandle: kernel32.func(
        'int32_t CloseHandle(void *)',
      ) as Kernel32ProbeBindings['closeHandle'],
    };
  } catch {
    cachedBindings = null;
  }
  return cachedBindings;
}

/** 严格只读查询 Windows 进程是否存活及创建时间；任何异常或权限受限均 fail-closed 返回 unknown。 */
export function probeWindowsProcess(pid: number): WindowsProcessState {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0 || pid > MAX_WIN32_PID)
    return { status: 'unknown' };
  const api = loadProbeBindings();
  if (!api) return { status: 'unknown' };
  try {
    api.setLastError(0);
    const handle = api.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (!handle) {
      const error = api.getLastError();
      return error === ERROR_INVALID_PARAMETER ? { status: 'gone' } : { status: 'unknown' };
    }
    try {
      const exitCode = Buffer.alloc(4);
      if (api.getExitCodeProcess(handle, exitCode) === 0) return { status: 'unknown' };
      if (exitCode.readUInt32LE(0) !== STILL_ACTIVE) return { status: 'gone' };
      const creation = Buffer.alloc(8);
      const exit = Buffer.alloc(8);
      const kernel = Buffer.alloc(8);
      const user = Buffer.alloc(8);
      if (api.getProcessTimes(handle, creation, exit, kernel, user) === 0)
        return { status: 'unknown' };
      const fileTime = creation.readBigUInt64LE(0);
      if (fileTime < UNIX_EPOCH_FILETIME) return { status: 'unknown' };
      const creationTimeMs = Number((fileTime - UNIX_EPOCH_FILETIME) / 10000n);
      const creationFileTime = fileTime.toString();
      if (
        !Number.isSafeInteger(creationTimeMs) ||
        creationTimeMs <= 0 ||
        !FILETIME_PATTERN.test(creationFileTime)
      )
        return { status: 'unknown' };
      return { status: 'alive', creationTimeMs, creationFileTime };
    } finally {
      api.closeHandle(handle);
    }
  } catch {
    return { status: 'unknown' };
  }
}
