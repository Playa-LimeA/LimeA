import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

export type NativePtr = unknown;

const PROCESS_QUERY_INFORMATION = 0x0400;
const TOKEN_ASSIGN_PRIMARY = 0x0001;
const TOKEN_DUPLICATE = 0x0002;
const TOKEN_QUERY = 0x0008;
const TOKEN_ADJUST_DEFAULT = 0x0080;
const SE_GROUP_LOGON_ID = 0xc0000000;
// 能力 SID 权限严格锁定为 MODIFY（含读写执行与删除，不含 WRITE_DAC / WRITE_OWNER），
// 避免受限进程篡改工作区或授权目录的 DACL/SACL。
export const CAPABILITY_MODIFY_MASK = 0x001301bf;
const FILE_DELETE_CHILD = 0x0040;
const FILE_ALL_ACCESS = 0x001f01ff;
const DISABLE_MAX_PRIVILEGE = 0x1;
const WRITE_RESTRICTED = 0x8;
const WIN_WORLD_SID = 1;
const WIN_LOW_LABEL_SID = 66;
const TOKEN_GROUPS = 2;
const TOKEN_DEFAULT_DACL = 6;
const TOKEN_INTEGRITY_LEVEL = 25;
const SE_GROUP_INTEGRITY = 0x00000020;
const DACL_SECURITY_INFORMATION = 0x00000004;
const LABEL_SECURITY_INFORMATION = 0x00000010;
const SYSTEM_MANDATORY_LABEL_ACE_TYPE = 0x11;
const SYSTEM_MANDATORY_LABEL_NO_WRITE_UP = 0x00000001;
const ACCESS_ALLOWED_ACE_TYPE = 0;
const ACCESS_DENIED_ACE_TYPE = 1;
const ACL_REVISION = 2;
const LPTR = 0x0040;
const SE_FILE_OBJECT = 1;
const TRUSTEE_IS_UNKNOWN = 0;
const TRUSTEE_IS_SID = 0;
const NO_MULTIPLE_TRUSTEE = 0;
const GRANT_ACCESS = 1;
const DENY_ACCESS = 3;
const REVOKE_ACCESS = 4;
const SUB_CONTAINERS_AND_OBJECTS_INHERIT = 0x3;
const CONTAINER_INHERIT_ACE = 0x2;
const ERROR_SUCCESS = 0;
const GENERIC_READ = 0x80000000;
const GENERIC_WRITE = 0x40000000;
const FILE_SHARE_READ = 0x00000001;
const FILE_SHARE_WRITE = 0x00000002;
const OPEN_EXISTING = 3;
const OPEN_ALWAYS = 4;
const LOCKFILE_EXCLUSIVE_LOCK = 0x2;
const SECURITY_MAX_SID_SIZE = 68;
const SID_AND_ATTRIBUTES_SIZE = 16;
const TOKEN_GROUPS_OFFSET = 8;
const EXPLICIT_ACCESS_W_SIZE = 48;
const ACL_HEADER_SIZE = 8;
const MANDATORY_ACE_OVERHEAD = 8;
const TOKEN_MANDATORY_LABEL_SIZE = 16;
const HANDLE_FLAG_INHERIT = 0x1;
const STD_OUTPUT_HANDLE = -11;
const STD_ERROR_HANDLE = -12;
const STARTF_USESHOWWINDOW = 0x1;
const STARTF_USESTDHANDLES = 0x100;
const SW_HIDE = 0;
const CREATE_SUSPENDED = 0x00000004;
const EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
const PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002n;
const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION = 1;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const STILL_ACTIVE = 259;

export class Win32AclError extends Error {
  readonly operation: string;
  readonly nativeCode: number;
  readonly code: string;
  constructor(operation: string, nativeCode: number, detail?: string, code = 'WIN32_ACL_ERROR') {
    super(`${operation} failed (${nativeCode}${detail ? `: ${detail}` : ''})`);
    this.name = 'Win32AclError';
    this.operation = operation;
    this.nativeCode = nativeCode;
    this.code = code;
  }
}

type KoffiModule = typeof import('koffi').default;

export interface Win32Bindings {
  koffi: KoffiModule;
  getLastError: () => number;
  openProcess: (access: number, inherit: number, pid: number) => NativePtr;
  openProcessToken: (process: NativePtr, access: number, outToken: Buffer) => number;
  getTokenInformation: (
    token: NativePtr,
    infoClass: number,
    buffer: Buffer | null,
    length: number,
    outLength: Buffer,
  ) => number;
  setTokenInformation: (
    token: NativePtr,
    infoClass: number,
    buffer: Buffer,
    length: number,
  ) => number;
  createRestrictedToken: (
    existingToken: NativePtr,
    flags: number,
    disableSidCount: number,
    sidsToDisable: Buffer | null,
    deletePrivilegeCount: number,
    privilegesToDelete: Buffer | null,
    restrictedSidCount: number,
    sidsToRestrict: Buffer | null,
    outNewToken: Buffer,
  ) => number;
  createWellKnownSid: (
    type: number,
    domainSid: NativePtr,
    outSid: Buffer,
    inOutSize: Buffer,
  ) => number;
  isValidSid: (sid: NativePtr) => number;
  getLengthSid: (sid: NativePtr) => number;
  copySid: (destLength: number, dest: Buffer, src: NativePtr) => number;
  convertStringSidToSidW: (stringSid: string, outSid: Buffer) => number;
  getNamedSecurityInfoW: (
    objectName: string,
    objectType: number,
    securityInfo: number,
    outOwner: Buffer | null,
    outGroup: Buffer | null,
    outDacl: Buffer | null,
    outSacl: Buffer | null,
    outDescriptor: Buffer,
  ) => number;
  setNamedSecurityInfoW: (
    objectName: string,
    objectType: number,
    securityInfo: number,
    owner: NativePtr,
    group: NativePtr,
    dacl: NativePtr,
    sacl: NativePtr,
  ) => number;
  setEntriesInAclW: (
    count: number,
    entries: Buffer,
    oldAcl: NativePtr,
    outNewAcl: Buffer,
  ) => number;
  deleteAce: (acl: NativePtr, aceIndex: number) => number;
  initializeAcl: (acl: NativePtr, length: number, revision: number) => number;
  addMandatoryAce: (
    acl: NativePtr,
    revision: number,
    aceFlags: number,
    mandatoryPolicy: number,
    labelSid: NativePtr,
  ) => number;
  localAlloc: (flags: number, bytes: number) => NativePtr;
  localFree: (ptr: NativePtr) => NativePtr;
  createFileW: (
    name: string,
    access: number,
    share: number,
    security: Buffer | null,
    disposition: number,
    flags: number,
    template: NativePtr,
  ) => NativePtr;
  lockFileEx: (
    file: NativePtr,
    flags: number,
    reserved: number,
    low: number,
    high: number,
    overlapped: Buffer,
  ) => number;
  unlockFileEx: (
    file: NativePtr,
    reserved: number,
    low: number,
    high: number,
    overlapped: Buffer,
  ) => number;
  closeHandle: (handle: NativePtr) => number;
  getStdHandle: (which: number) => NativePtr;
  setHandleInformation: (handle: NativePtr, mask: number, flags: number) => number;
  getConsoleWindow: () => NativePtr;
  allocConsole: () => number;
  setConsoleCP: (codePage: number) => number;
  setConsoleOutputCP: (codePage: number) => number;
  showWindow: (hwnd: NativePtr, cmdShow: number) => number;
  createJobObjectW: (security: NativePtr, name: string | null) => NativePtr;
  setInformationJobObject: (
    job: NativePtr,
    infoClass: number,
    info: Buffer,
    length: number,
  ) => number;
  queryInformationJobObject: (
    job: NativePtr,
    infoClass: number,
    info: Buffer,
    length: number,
    outLength: Buffer | null,
  ) => number;
  assignProcessToJobObject: (job: NativePtr, process: NativePtr) => number;
  isProcessInJob: (process: NativePtr, job: NativePtr, outResult: Buffer) => number;
  terminateJobObject: (job: NativePtr, exitCode: number) => number;
  initializeProcThreadAttributeList: (
    list: Buffer | null,
    count: number,
    flags: number,
    inOutSize: Buffer,
  ) => number;
  updateProcThreadAttribute: (
    list: Buffer,
    flags: number,
    attribute: bigint,
    value: Buffer,
    size: number,
    previous: NativePtr,
    returnSize: NativePtr,
  ) => number;
  deleteProcThreadAttributeList: (list: Buffer) => void;
  createProcessAsUserW: (
    token: NativePtr,
    applicationName: string | null,
    commandLine: Buffer,
    processAttributes: NativePtr,
    threadAttributes: NativePtr,
    inheritHandles: number,
    creationFlags: number,
    environment: NativePtr,
    currentDirectory: string,
    startupInfo: Buffer,
    processInformation: Buffer,
  ) => number;
  resumeThread: (thread: NativePtr) => number;
  terminateProcess: (process: NativePtr, exitCode: number) => number;
  waitForSingleObject: (handle: NativePtr, timeoutMs: number) => number;
  getExitCodeProcess: (process: NativePtr, outExitCode: Buffer) => number;
}

let cachedBindings: Win32Bindings | undefined;

export function loadWin32Bindings(): Win32Bindings {
  if (cachedBindings) return cachedBindings;
  const koffi = createRequire(import.meta.url)('koffi') as KoffiModule;
  const kernel32 = koffi.load('kernel32.dll');
  const advapi32 = koffi.load('advapi32.dll');
  const user32 = koffi.load('user32.dll');
  cachedBindings = {
    koffi,
    getLastError: kernel32.func('uint32_t GetLastError()') as Win32Bindings['getLastError'],
    openProcess: kernel32.func(
      'void *OpenProcess(uint32_t, int32_t, uint32_t)',
    ) as Win32Bindings['openProcess'],
    openProcessToken: advapi32.func(
      'int32_t OpenProcessToken(void *, uint32_t, void *)',
    ) as Win32Bindings['openProcessToken'],
    getTokenInformation: advapi32.func(
      'int32_t GetTokenInformation(void *, uint32_t, void *, uint32_t, void *)',
    ) as Win32Bindings['getTokenInformation'],
    setTokenInformation: advapi32.func(
      'int32_t SetTokenInformation(void *, uint32_t, void *, uint32_t)',
    ) as Win32Bindings['setTokenInformation'],
    createRestrictedToken: advapi32.func(
      'int32_t CreateRestrictedToken(void *, uint32_t, uint32_t, void *, uint32_t, void *, uint32_t, void *, void *)',
    ) as Win32Bindings['createRestrictedToken'],
    createWellKnownSid: advapi32.func(
      'int32_t CreateWellKnownSid(uint32_t, void *, void *, void *)',
    ) as Win32Bindings['createWellKnownSid'],
    isValidSid: advapi32.func('int32_t IsValidSid(void *)') as Win32Bindings['isValidSid'],
    getLengthSid: advapi32.func('uint32_t GetLengthSid(void *)') as Win32Bindings['getLengthSid'],
    copySid: advapi32.func('int32_t CopySid(uint32_t, void *, void *)') as Win32Bindings['copySid'],
    convertStringSidToSidW: advapi32.func(
      'int32_t ConvertStringSidToSidW(str16, void *)',
    ) as Win32Bindings['convertStringSidToSidW'],
    getNamedSecurityInfoW: advapi32.func(
      'uint32_t GetNamedSecurityInfoW(str16, uint32_t, uint32_t, void *, void *, void *, void *, void *)',
    ) as Win32Bindings['getNamedSecurityInfoW'],
    setNamedSecurityInfoW: advapi32.func(
      'uint32_t SetNamedSecurityInfoW(str16, uint32_t, uint32_t, void *, void *, void *, void *)',
    ) as Win32Bindings['setNamedSecurityInfoW'],
    setEntriesInAclW: advapi32.func(
      'uint32_t SetEntriesInAclW(uint32_t, void *, void *, void *)',
    ) as Win32Bindings['setEntriesInAclW'],
    deleteAce: advapi32.func('int32_t DeleteAce(void *, uint32_t)') as Win32Bindings['deleteAce'],
    initializeAcl: advapi32.func(
      'int32_t InitializeAcl(void *, uint32_t, uint32_t)',
    ) as Win32Bindings['initializeAcl'],
    addMandatoryAce: advapi32.func(
      'int32_t AddMandatoryAce(void *, uint32_t, uint32_t, uint32_t, void *)',
    ) as Win32Bindings['addMandatoryAce'],
    localAlloc: kernel32.func('void *LocalAlloc(uint32_t, size_t)') as Win32Bindings['localAlloc'],
    localFree: kernel32.func('void *LocalFree(void *)') as Win32Bindings['localFree'],
    createFileW: kernel32.func(
      'void *CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)',
    ) as Win32Bindings['createFileW'],
    lockFileEx: kernel32.func(
      'int32_t LockFileEx(void *, uint32_t, uint32_t, uint32_t, uint32_t, void *)',
    ) as Win32Bindings['lockFileEx'],
    unlockFileEx: kernel32.func(
      'int32_t UnlockFileEx(void *, uint32_t, uint32_t, uint32_t, void *)',
    ) as Win32Bindings['unlockFileEx'],
    closeHandle: kernel32.func('int32_t CloseHandle(void *)') as Win32Bindings['closeHandle'],
    getStdHandle: kernel32.func('void *GetStdHandle(int32_t)') as Win32Bindings['getStdHandle'],
    setHandleInformation: kernel32.func(
      'int32_t SetHandleInformation(void *, uint32_t, uint32_t)',
    ) as Win32Bindings['setHandleInformation'],
    getConsoleWindow: kernel32.func(
      'void *GetConsoleWindow()',
    ) as Win32Bindings['getConsoleWindow'],
    allocConsole: kernel32.func('int32_t AllocConsole()') as Win32Bindings['allocConsole'],
    setConsoleCP: kernel32.func('int32_t SetConsoleCP(uint32_t)') as Win32Bindings['setConsoleCP'],
    setConsoleOutputCP: kernel32.func(
      'int32_t SetConsoleOutputCP(uint32_t)',
    ) as Win32Bindings['setConsoleOutputCP'],
    showWindow: user32.func('int32_t ShowWindow(void *, int32_t)') as Win32Bindings['showWindow'],
    createJobObjectW: kernel32.func(
      'void *CreateJobObjectW(void *, str16)',
    ) as Win32Bindings['createJobObjectW'],
    setInformationJobObject: kernel32.func(
      'int32_t SetInformationJobObject(void *, int32_t, void *, uint32_t)',
    ) as Win32Bindings['setInformationJobObject'],
    queryInformationJobObject: kernel32.func(
      'int32_t QueryInformationJobObject(void *, int32_t, void *, uint32_t, void *)',
    ) as Win32Bindings['queryInformationJobObject'],
    assignProcessToJobObject: kernel32.func(
      'int32_t AssignProcessToJobObject(void *, void *)',
    ) as Win32Bindings['assignProcessToJobObject'],
    isProcessInJob: kernel32.func(
      'int32_t IsProcessInJob(void *, void *, void *)',
    ) as Win32Bindings['isProcessInJob'],
    terminateJobObject: kernel32.func(
      'int32_t TerminateJobObject(void *, uint32_t)',
    ) as Win32Bindings['terminateJobObject'],
    initializeProcThreadAttributeList: kernel32.func(
      'int32_t InitializeProcThreadAttributeList(void *, uint32_t, uint32_t, void *)',
    ) as Win32Bindings['initializeProcThreadAttributeList'],
    updateProcThreadAttribute: kernel32.func(
      'int32_t UpdateProcThreadAttribute(void *, uint32_t, uintptr_t, void *, size_t, void *, void *)',
    ) as Win32Bindings['updateProcThreadAttribute'],
    deleteProcThreadAttributeList: kernel32.func(
      'void DeleteProcThreadAttributeList(void *)',
    ) as Win32Bindings['deleteProcThreadAttributeList'],
    createProcessAsUserW: advapi32.func(
      'int32_t CreateProcessAsUserW(void *, str16, void *, void *, void *, int32_t, uint32_t, void *, str16, void *, void *)',
    ) as Win32Bindings['createProcessAsUserW'],
    resumeThread: kernel32.func('uint32_t ResumeThread(void *)') as Win32Bindings['resumeThread'],
    terminateProcess: kernel32.func(
      'int32_t TerminateProcess(void *, uint32_t)',
    ) as Win32Bindings['terminateProcess'],
    waitForSingleObject: kernel32.func(
      'uint32_t WaitForSingleObject(void *, uint32_t)',
    ) as Win32Bindings['waitForSingleObject'],
    getExitCodeProcess: kernel32.func(
      'int32_t GetExitCodeProcess(void *, void *)',
    ) as Win32Bindings['getExitCodeProcess'],
  };
  return cachedBindings;
}

function ptrAddress(api: Win32Bindings, ptr: NativePtr): bigint {
  return api.koffi.address(ptr);
}

function isNullPtr(api: Win32Bindings, ptr: NativePtr): boolean {
  return !ptr || ptrAddress(api, ptr) === 0n;
}

function isInvalidHandle(api: Win32Bindings, ptr: NativePtr): boolean {
  return !ptr || ptrAddress(api, ptr) === 0xffffffffffffffffn || ptrAddress(api, ptr) === 0n;
}

function decodePtrSlot(slot: Buffer): bigint {
  return slot.readBigUInt64LE(0);
}

function decodeUint8At(api: Win32Bindings, ptr: NativePtr, offset: number): number {
  return api.koffi.decode(ptr, offset, 'uint8_t') as number;
}

function decodeUint16At(api: Win32Bindings, ptr: NativePtr, offset: number): number {
  return api.koffi.decode(ptr, offset, 'uint16_t') as number;
}

function decodeUint32At(api: Win32Bindings, ptr: NativePtr, offset: number): number {
  return api.koffi.decode(ptr, offset, 'uint32_t') as number;
}

/** 比较两处内存中的二进制 SID（逐字节核对版本、子权限数、6 字节标识权限及各 32 位子权限）。 */
function sameSidAt(
  api: Win32Bindings,
  a: NativePtr,
  aOffset: number,
  b: NativePtr,
  bOffset: number,
): boolean {
  const revA = decodeUint8At(api, a, aOffset);
  const subA = decodeUint8At(api, a, aOffset + 1);
  if (revA !== decodeUint8At(api, b, bOffset) || subA !== decodeUint8At(api, b, bOffset + 1))
    return false;
  if (subA > 15) return false;
  const totalBytes = 8 + subA * 4;
  for (let i = 2; i < totalBytes; i++) {
    if (decodeUint8At(api, a, aOffset + i) !== decodeUint8At(api, b, bOffset + i)) return false;
  }
  return true;
}

/** 判定内联 SID 是否属于 LimeA/受限令牌能力域 S-1-4-*（Authority=4）。 */
function isCapabilitySidAt(api: Win32Bindings, ptr: NativePtr, offset: number): boolean {
  const revision = decodeUint8At(api, ptr, offset);
  const subCount = decodeUint8At(api, ptr, offset + 1);
  if (revision !== 1 || subCount < 2 || subCount > 15) return false;
  return (
    decodeUint8At(api, ptr, offset + 2) === 0 &&
    decodeUint8At(api, ptr, offset + 3) === 0 &&
    decodeUint8At(api, ptr, offset + 4) === 0 &&
    decodeUint8At(api, ptr, offset + 5) === 0 &&
    decodeUint8At(api, ptr, offset + 6) === 0 &&
    decodeUint8At(api, ptr, offset + 7) === 4
  );
}

/** 规范化路径用于确定性 SID 与锁文件名派生：统一小写，去除非盘符根的尾部反斜杠。 */
export function normalizeAclKeyPath(path: string): string {
  const lower = path.replaceAll('/', '\\').toLowerCase();
  return /^[a-z]:\\$/.test(lower) ? lower : lower.replace(/\\+$/, '');
}

/** 从规范工作区路径派生确定性能力 SID（S-1-4-x-y），跨会话复用常驻 ACE。 */
export function workspaceWriteSid(canonicalPath: string): string {
  const digest = createHash('sha256').update(normalizeAclKeyPath(canonicalPath), 'utf8').digest();
  const first = (digest.readUInt32LE(0) % (2 ** 30 - 1)) + 1;
  const second = (digest.readUInt32LE(4) % (2 ** 30 - 1)) + 1;
  return `S-1-4-${first}-${second}`;
}

/** 为单次执行的私有临时目录或外部临时写目录派生随机独立能力 SID（S-1-4-x-y-1）。 */
export function ephemeralWriteSid(seed = randomBytes(16)): string {
  const digest = createHash('sha256').update('ephemeral\0', 'utf8').update(seed).digest();
  const first = (digest.readUInt32LE(0) % (2 ** 30 - 1)) + 1;
  const second = (digest.readUInt32LE(4) % (2 ** 30 - 1)) + 1;
  return `S-1-4-${first}-${second}-1`;
}

function buildExplicitAccess(
  api: Win32Bindings,
  sidPtr: NativePtr,
  mode: number,
  permissions: number,
  inheritance: number = SUB_CONTAINERS_AND_OBJECTS_INHERIT,
): Buffer {
  const entry = Buffer.alloc(EXPLICIT_ACCESS_W_SIZE);
  entry.writeUInt32LE(permissions, 0);
  entry.writeUInt32LE(mode, 4);
  entry.writeUInt32LE(inheritance, 8);
  entry.writeUInt32LE(NO_MULTIPLE_TRUSTEE, 24);
  entry.writeUInt32LE(TRUSTEE_IS_SID, 28);
  entry.writeUInt32LE(TRUSTEE_IS_UNKNOWN, 32);
  entry.writeBigUInt64LE(ptrAddress(api, sidPtr), 40);
  return entry;
}

export function makeWellKnownSid(api: Win32Bindings, type: number): Buffer {
  const sid = Buffer.alloc(SECURITY_MAX_SID_SIZE);
  const sizeSlot = Buffer.alloc(4);
  sizeSlot.writeUInt32LE(SECURITY_MAX_SID_SIZE, 0);
  if (api.createWellKnownSid(type, null, sid, sizeSlot) === 0)
    throw new Win32AclError('CreateWellKnownSid', api.getLastError(), `type=${type}`);
  if (api.isValidSid(sid) === 0)
    throw new Win32AclError('IsValidSid', api.getLastError(), `type=${type}`);
  return sid;
}

export function parseSidString(api: Win32Bindings, sddl: string): NativePtr {
  const slot = Buffer.alloc(8);
  if (api.convertStringSidToSidW(sddl, slot) === 0)
    throw new Win32AclError('ConvertStringSidToSidW', api.getLastError(), sddl);
  const address = decodePtrSlot(slot);
  if (address === 0n) throw new Win32AclError('ConvertStringSidToSidW', api.getLastError(), sddl);
  return api.koffi.decode(slot, 'void *');
}

function withPathLock<T>(
  api: Win32Bindings,
  lockDirectory: string,
  targetPath: string,
  action: () => T,
): T {
  const digest = createHash('sha256')
    .update(normalizeAclKeyPath(targetPath), 'utf8')
    .digest('hex')
    .slice(0, 16);
  mkdirSync(lockDirectory, { recursive: true });
  const lockPath = join(lockDirectory, `${digest}.lock`);
  const handle = api.createFileW(
    lockPath,
    GENERIC_READ | GENERIC_WRITE,
    FILE_SHARE_READ | FILE_SHARE_WRITE,
    null,
    OPEN_ALWAYS,
    0,
    null,
  );
  if (isInvalidHandle(api, handle))
    throw new Win32AclError('CreateFileW', api.getLastError(), lockPath);
  const overlapped = Buffer.alloc(32);
  if (api.lockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, overlapped) === 0) {
    const code = api.getLastError();
    api.closeHandle(handle);
    throw new Win32AclError('LockFileEx', code, lockPath);
  }
  let result: T;
  try {
    result = action();
  } catch (error) {
    api.unlockFileEx(handle, 0, 1, 0, overlapped);
    api.closeHandle(handle);
    throw error;
  }
  if (api.unlockFileEx(handle, 0, 1, 0, overlapped) === 0) {
    const code = api.getLastError();
    api.closeHandle(handle);
    throw new Win32AclError('UnlockFileEx', code, lockPath);
  }
  if (api.closeHandle(handle) === 0)
    throw new Win32AclError('CloseHandle', api.getLastError(), lockPath);
  return result;
}

function readCurrentSecurity(
  api: Win32Bindings,
  path: string,
): { oldAcl: NativePtr | null; labelAcl: NativePtr | null; descriptor: NativePtr | null } {
  const daclSlot = Buffer.alloc(8);
  const saclSlot = Buffer.alloc(8);
  const descriptorSlot = Buffer.alloc(8);
  const status = api.getNamedSecurityInfoW(
    path,
    SE_FILE_OBJECT,
    DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION,
    null,
    null,
    daclSlot,
    saclSlot,
    descriptorSlot,
  );
  if (status !== ERROR_SUCCESS) throw new Win32AclError('GetNamedSecurityInfoW', status, path);
  return {
    oldAcl: decodePtrSlot(daclSlot) === 0n ? null : api.koffi.decode(daclSlot, 'void *'),
    labelAcl: decodePtrSlot(saclSlot) === 0n ? null : api.koffi.decode(saclSlot, 'void *'),
    descriptor:
      decodePtrSlot(descriptorSlot) === 0n ? null : api.koffi.decode(descriptorSlot, 'void *'),
  };
}

function buildLowLabelAcl(api: Win32Bindings, lowLabelSidPtr: NativePtr): NativePtr {
  const sidLength = api.getLengthSid(lowLabelSidPtr);
  if (sidLength === 0) throw new Win32AclError('GetLengthSid', api.getLastError(), 'low-label');
  const aclLength = ACL_HEADER_SIZE + MANDATORY_ACE_OVERHEAD + sidLength;
  const acl = api.localAlloc(LPTR, aclLength);
  if (isNullPtr(api, acl)) throw new Win32AclError('LocalAlloc', api.getLastError(), 'low-label');
  if (api.initializeAcl(acl, aclLength, ACL_REVISION) === 0) {
    const code = api.getLastError();
    api.localFree(acl);
    throw new Win32AclError('InitializeAcl', code, 'low-label');
  }
  if (
    api.addMandatoryAce(
      acl,
      ACL_REVISION,
      SUB_CONTAINERS_AND_OBJECTS_INHERIT,
      SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
      lowLabelSidPtr,
    ) === 0
  ) {
    const code = api.getLastError();
    api.localFree(acl);
    throw new Win32AclError('AddMandatoryAce', code, 'low-label');
  }
  return acl;
}

function findExactAceIndex(
  api: Win32Bindings,
  acl: NativePtr,
  aceType: number,
  inheritance: number,
  mask: number,
  sidPtr: NativePtr,
): number {
  const aclSize = decodeUint16At(api, acl, 2);
  const aceCount = decodeUint16At(api, acl, 4);
  if (aclSize < 8 || aclSize > 1_048_576) return -1;
  let offset = 8;
  for (let index = 0; index < aceCount; index++) {
    const aceSize = decodeUint16At(api, acl, offset + 2);
    if (aceSize < 8 || offset + aceSize > aclSize) return -1;
    if (
      decodeUint8At(api, acl, offset) === aceType &&
      decodeUint8At(api, acl, offset + 1) === inheritance &&
      decodeUint32At(api, acl, offset + 4) === mask &&
      sameSidAt(api, acl, offset + 8, sidPtr, 0)
    )
      return index;
    offset += aceSize;
  }
  return -1;
}

function hasOtherCapabilityGrant(
  api: Win32Bindings,
  acl: NativePtr,
  excludeSidPtr?: NativePtr,
): boolean {
  const aclSize = decodeUint16At(api, acl, 2);
  const aceCount = decodeUint16At(api, acl, 4);
  if (aclSize < 8 || aclSize > 1_048_576) return false;
  let offset = 8;
  for (let index = 0; index < aceCount; index++) {
    const aceSize = decodeUint16At(api, acl, offset + 2);
    if (aceSize < 8 || offset + aceSize > aclSize) return false;
    const isAllow = decodeUint8At(api, acl, offset) === ACCESS_ALLOWED_ACE_TYPE;
    if (
      isAllow &&
      isCapabilitySidAt(api, acl, offset + 8) &&
      (!excludeSidPtr || !sameSidAt(api, acl, offset + 8, excludeSidPtr, 0))
    )
      return true;
    offset += aceSize;
  }
  return false;
}

export interface GrantRecord {
  path: string;
  sid: string;
  standing: boolean;
  /** 仅对临时外部目录有效：施加前该目录本身（无其他 LimeA 能力 SID 时）是否已存在 Low 标签。 */
  preExistingLowLabel: boolean;
  /** 仅对临时外部目录有效：施加前该目录本身（无其他 LimeA 能力 SID 时）是否已存在 Everyone DENY FILE_DELETE_CHILD。 */
  preExistingWorldDeleteDeny: boolean;
}

export function grantDirectoryWrite(
  api: Win32Bindings,
  lockDirectory: string,
  path: string,
  sidString: string,
  standing: boolean,
): GrantRecord {
  const sidPtr = parseSidString(api, sidString);
  const lowLabelSid = makeWellKnownSid(api, WIN_LOW_LABEL_SID);
  const worldSid = makeWellKnownSid(api, WIN_WORLD_SID);
  try {
    return withPathLock(api, lockDirectory, path, () => {
      const { oldAcl, labelAcl, descriptor } = readCurrentSecurity(api, path);
      const hasOtherCapability = oldAcl !== null && hasOtherCapabilityGrant(api, oldAcl, sidPtr);
      const hasExactLabel =
        labelAcl !== null &&
        findExactAceIndex(
          api,
          labelAcl,
          SYSTEM_MANDATORY_LABEL_ACE_TYPE,
          SUB_CONTAINERS_AND_OBJECTS_INHERIT,
          SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
          lowLabelSid,
        ) >= 0;
      const hasExactDeny =
        oldAcl !== null &&
        findExactAceIndex(
          api,
          oldAcl,
          ACCESS_DENIED_ACE_TYPE,
          CONTAINER_INHERIT_ACE,
          FILE_DELETE_CHILD,
          worldSid,
        ) >= 0;
      const hasExactGrant =
        oldAcl !== null &&
        findExactAceIndex(
          api,
          oldAcl,
          ACCESS_ALLOWED_ACE_TYPE,
          SUB_CONTAINERS_AND_OBJECTS_INHERIT,
          CAPABILITY_MODIFY_MASK,
          sidPtr,
        ) >= 0;
      // 并发持有者已写入标签/拒绝项时，不将其误认为目录原生自带，确保最后退出者完整清理。
      const record: GrantRecord = {
        path,
        sid: sidString,
        standing,
        preExistingLowLabel: !hasOtherCapability && hasExactLabel,
        preExistingWorldDeleteDeny: !hasOtherCapability && hasExactDeny,
      };
      if (hasExactGrant && hasExactDeny && hasExactLabel) {
        if (descriptor !== null) api.localFree(descriptor);
        return record;
      }
      let labelAclNew: NativePtr | null = null;
      const newAclSlot = Buffer.alloc(8);
      try {
        labelAclNew = buildLowLabelAcl(api, lowLabelSid);
        const entries = Buffer.concat([
          buildExplicitAccess(api, worldSid, DENY_ACCESS, FILE_DELETE_CHILD, CONTAINER_INHERIT_ACE),
          buildExplicitAccess(api, sidPtr, GRANT_ACCESS, CAPABILITY_MODIFY_MASK),
        ]);
        const mergeStatus = api.setEntriesInAclW(2, entries, oldAcl, newAclSlot);
        if (mergeStatus !== ERROR_SUCCESS)
          throw new Win32AclError('SetEntriesInAclW', mergeStatus, path);
        const newAclAddress = decodePtrSlot(newAclSlot);
        if (newAclAddress === 0n)
          throw new Win32AclError('SetEntriesInAclW', api.getLastError(), path);
        const newAcl = api.koffi.decode(newAclSlot, 'void *');
        if (descriptor !== null) api.localFree(descriptor);
        const applyStatus = api.setNamedSecurityInfoW(
          path,
          SE_FILE_OBJECT,
          DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION,
          null,
          null,
          newAcl,
          labelAclNew,
        );
        api.localFree(newAcl);
        api.localFree(labelAclNew);
        labelAclNew = null;
        if (applyStatus !== ERROR_SUCCESS)
          throw new Win32AclError('SetNamedSecurityInfoW', applyStatus, path);
        return record;
      } catch (error) {
        if (descriptor !== null) api.localFree(descriptor);
        if (labelAclNew !== null) api.localFree(labelAclNew);
        throw error;
      }
    });
  } finally {
    api.localFree(sidPtr);
  }
}

export function revokeDirectoryWrite(
  api: Win32Bindings,
  lockDirectory: string,
  grant: GrantRecord,
): void {
  if (grant.standing) return;
  const sidPtr = parseSidString(api, grant.sid);
  const worldSid = makeWellKnownSid(api, WIN_WORLD_SID);
  try {
    withPathLock(api, lockDirectory, grant.path, () => {
      const { oldAcl, descriptor } = readCurrentSecurity(api, grant.path);
      if (oldAcl === null) {
        if (descriptor !== null) api.localFree(descriptor);
        return;
      }
      const otherHolderExists = hasOtherCapabilityGrant(api, oldAcl, sidPtr);
      const newAclSlot = Buffer.alloc(8);
      const revokeEntry = buildExplicitAccess(api, sidPtr, REVOKE_ACCESS, 0);
      const mergeStatus = api.setEntriesInAclW(1, revokeEntry, oldAcl, newAclSlot);
      if (descriptor !== null) api.localFree(descriptor);
      if (mergeStatus !== ERROR_SUCCESS)
        throw new Win32AclError('SetEntriesInAclW', mergeStatus, grant.path);
      const newAclAddress = decodePtrSlot(newAclSlot);
      if (newAclAddress === 0n)
        throw new Win32AclError('SetEntriesInAclW', api.getLastError(), grant.path);
      const newAcl = api.koffi.decode(newAclSlot, 'void *');
      try {
        // 无其他能力持有者且目录原本不含该拒绝项时，精准移除那一条 Everyone DENY FILE_DELETE_CHILD，
        // 避免 REVOKE_ACCESS 误删目录上原本的 Everyone 允许项。
        if (!otherHolderExists && !grant.preExistingWorldDeleteDeny) {
          for (;;) {
            const denyIndex = findExactAceIndex(
              api,
              newAcl,
              ACCESS_DENIED_ACE_TYPE,
              CONTAINER_INHERIT_ACE,
              FILE_DELETE_CHILD,
              worldSid,
            );
            if (denyIndex < 0) break;
            if (api.deleteAce(newAcl, denyIndex) === 0)
              throw new Win32AclError('DeleteAce', api.getLastError(), grant.path);
          }
        }
        const clearLabel = !otherHolderExists && !grant.preExistingLowLabel;
        const applyStatus = api.setNamedSecurityInfoW(
          grant.path,
          SE_FILE_OBJECT,
          clearLabel
            ? DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION
            : DACL_SECURITY_INFORMATION,
          null,
          null,
          newAcl,
          null,
        );
        if (applyStatus !== ERROR_SUCCESS)
          throw new Win32AclError('SetNamedSecurityInfoW', applyStatus, grant.path);
      } finally {
        api.localFree(newAcl);
      }
    });
  } finally {
    api.localFree(sidPtr);
  }
}

function openCurrentProcessToken(api: Win32Bindings): NativePtr {
  const processHandle = api.openProcess(PROCESS_QUERY_INFORMATION, 0, process.pid);
  if (isNullPtr(api, processHandle))
    throw new Win32AclError('OpenProcess', api.getLastError(), `pid=${process.pid}`);
  const tokenSlot = Buffer.alloc(8);
  const ok = api.openProcessToken(
    processHandle,
    TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ADJUST_DEFAULT | TOKEN_ASSIGN_PRIMARY,
    tokenSlot,
  );
  const errorCode = api.getLastError();
  api.closeHandle(processHandle);
  if (ok === 0 || decodePtrSlot(tokenSlot) === 0n)
    throw new Win32AclError('OpenProcessToken', errorCode);
  return api.koffi.decode(tokenSlot, 'void *');
}

function findLogonSid(api: Win32Bindings, token: NativePtr): Buffer {
  const neededSlot = Buffer.alloc(4);
  api.getTokenInformation(token, TOKEN_GROUPS, null, 0, neededSlot);
  const needed = neededSlot.readUInt32LE(0);
  if (needed < TOKEN_GROUPS_OFFSET)
    throw new Win32AclError('GetTokenInformation', api.getLastError(), 'TokenGroups');
  const groups = Buffer.alloc(needed);
  if (api.getTokenInformation(token, TOKEN_GROUPS, groups, groups.length, neededSlot) === 0)
    throw new Win32AclError('GetTokenInformation', api.getLastError(), 'TokenGroups');
  const count = groups.readUInt32LE(0);
  for (let i = 0; i < count; i++) {
    const entryOffset = TOKEN_GROUPS_OFFSET + i * SID_AND_ATTRIBUTES_SIZE;
    const attributes = groups.readUInt32LE(entryOffset + 8);
    if ((attributes & SE_GROUP_LOGON_ID) >>> 0 !== SE_GROUP_LOGON_ID >>> 0) continue;
    const sidSlot = groups.subarray(entryOffset, entryOffset + 8);
    if (decodePtrSlot(sidSlot) === 0n) continue;
    const sidPtr = api.koffi.decode(sidSlot, 'void *');
    const length = api.getLengthSid(sidPtr);
    if (length === 0) throw new Win32AclError('GetLengthSid', api.getLastError(), 'logon-sid');
    const copy = Buffer.alloc(length);
    if (api.copySid(length, copy, sidPtr) === 0)
      throw new Win32AclError('CopySid', api.getLastError(), 'logon-sid');
    return copy;
  }
  throw new Win32AclError('GetTokenInformation', 0, 'missing-logon-sid');
}

function setTokenDefaultDacl(api: Win32Bindings, token: NativePtr, sidPtr: NativePtr): void {
  const neededSlot = Buffer.alloc(4);
  api.getTokenInformation(token, TOKEN_DEFAULT_DACL, null, 0, neededSlot);
  const needed = neededSlot.readUInt32LE(0);
  if (needed < 8)
    throw new Win32AclError('GetTokenInformation', api.getLastError(), 'TokenDefaultDacl');
  const buffer = Buffer.alloc(needed);
  if (api.getTokenInformation(token, TOKEN_DEFAULT_DACL, buffer, buffer.length, neededSlot) === 0)
    throw new Win32AclError('GetTokenInformation', api.getLastError(), 'TokenDefaultDacl');
  const currentDaclSlot = buffer.subarray(0, 8);
  const currentDacl =
    decodePtrSlot(currentDaclSlot) === 0n ? null : api.koffi.decode(currentDaclSlot, 'void *');
  const newDaclSlot = Buffer.alloc(8);
  const status = api.setEntriesInAclW(
    1,
    buildExplicitAccess(api, sidPtr, GRANT_ACCESS, FILE_ALL_ACCESS),
    currentDacl,
    newDaclSlot,
  );
  if (status !== ERROR_SUCCESS || decodePtrSlot(newDaclSlot) === 0n)
    throw new Win32AclError('SetEntriesInAclW', status, 'TokenDefaultDacl');
  const newDacl = api.koffi.decode(newDaclSlot, 'void *');
  try {
    if (api.setTokenInformation(token, TOKEN_DEFAULT_DACL, newDaclSlot, 8) === 0)
      throw new Win32AclError('SetTokenInformation', api.getLastError(), 'TokenDefaultDacl');
  } finally {
    api.localFree(newDacl);
  }
}

function setTokenLowIntegrity(api: Win32Bindings, token: NativePtr, lowLabelSid: Buffer): void {
  const sidLength = api.getLengthSid(lowLabelSid);
  if (sidLength === 0) throw new Win32AclError('GetLengthSid', api.getLastError(), 'low-integrity');
  const info = Buffer.alloc(TOKEN_MANDATORY_LABEL_SIZE + sidLength);
  info.writeBigUInt64LE(ptrAddress(api, lowLabelSid), 0);
  info.writeUInt32LE(SE_GROUP_INTEGRITY, 8);
  if (api.setTokenInformation(token, TOKEN_INTEGRITY_LEVEL, info, info.length) === 0)
    throw new Win32AclError('SetTokenInformation', api.getLastError(), 'TokenIntegrityLevel');
}

/** 构造 WRITE_RESTRICTED + Low 完整性受限主令牌；调用方负责 CloseHandle。 */
export function createWriteRestrictedToken(
  api: Win32Bindings,
  writeSids: readonly string[],
  defaultDaclSid: string,
): NativePtr {
  const currentToken = openCurrentProcessToken(api);
  const parsedSids: NativePtr[] = [];
  let defaultSidPtr: NativePtr | null = null;
  try {
    const logonSid = findLogonSid(api, currentToken);
    const worldSid = makeWellKnownSid(api, WIN_WORLD_SID);
    const lowLabelSid = makeWellKnownSid(api, WIN_LOW_LABEL_SID);
    for (const sid of writeSids) parsedSids.push(parseSidString(api, sid));
    defaultSidPtr = parseSidString(api, defaultDaclSid);
    const allRestricting: NativePtr[] = [logonSid, worldSid, ...parsedSids];
    const restrictingBuffer = Buffer.alloc(SID_AND_ATTRIBUTES_SIZE * allRestricting.length);
    for (let i = 0; i < allRestricting.length; i++)
      restrictingBuffer.writeBigUInt64LE(
        ptrAddress(api, allRestricting[i]!),
        i * SID_AND_ATTRIBUTES_SIZE,
      );
    const tokenSlot = Buffer.alloc(8);
    if (
      api.createRestrictedToken(
        currentToken,
        DISABLE_MAX_PRIVILEGE | WRITE_RESTRICTED,
        0,
        null,
        0,
        null,
        allRestricting.length,
        restrictingBuffer,
        tokenSlot,
      ) === 0 ||
      decodePtrSlot(tokenSlot) === 0n
    )
      throw new Win32AclError('CreateRestrictedToken', api.getLastError());
    const restrictedToken = api.koffi.decode(tokenSlot, 'void *');
    try {
      setTokenDefaultDacl(api, restrictedToken, defaultSidPtr);
      setTokenLowIntegrity(api, restrictedToken, lowLabelSid);
      return restrictedToken;
    } catch (error) {
      api.closeHandle(restrictedToken);
      throw error;
    }
  } finally {
    for (const sid of parsedSids) api.localFree(sid);
    if (defaultSidPtr !== null) api.localFree(defaultSidPtr);
    api.closeHandle(currentToken);
  }
}

/** 只读探测当前 Windows 宿主是否具备运行 windows-acl 受限令牌所需的系统原语。 */
export function probeWindowsAclSupport(): boolean {
  if (process.platform !== 'win32' || process.arch !== 'x64') return false;
  try {
    const api = loadWin32Bindings();
    const token = openCurrentProcessToken(api);
    try {
      findLogonSid(api, token);
      makeWellKnownSid(api, WIN_WORLD_SID);
      makeWellKnownSid(api, WIN_LOW_LABEL_SID);
      return true;
    } finally {
      api.closeHandle(token);
    }
  } catch {
    return false;
  }
}

export interface SpawnedRestrictedProcess {
  pid: number;
  jobHandle: NativePtr;
  processHandle: NativePtr;
  dispose: () => void;
}

/**
 * 挂起创建受限子进程、仅白名单继承 [NUL, stdout, stderr]、纳管 KILL_ON_JOB_CLOSE 作业对象后恢复运行。
 * 绝不传 CREATE_NEW_CONSOLE / CREATE_NO_WINDOW，避免 Low IL + WRITE_RESTRICTED 下 0xC0000142。
 */
export function spawnRestrictedInJob(
  api: Win32Bindings,
  token: NativePtr,
  options: { applicationName: string; commandLine: string; cwd: string },
): SpawnedRestrictedProcess {
  const jobHandle = api.createJobObjectW(null, null);
  if (isNullPtr(api, jobHandle)) throw new Win32AclError('CreateJobObjectW', api.getLastError());
  let nulHandle: NativePtr = null;
  let attrList: Buffer | null = null;
  let processHandle: NativePtr = null;
  let threadHandle: NativePtr = null;
  let started = false;
  try {
    const limit = Buffer.alloc(144);
    limit.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 16);
    if (
      api.setInformationJobObject(
        jobHandle,
        JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
        limit,
        limit.length,
      ) === 0
    )
      throw new Win32AclError('SetInformationJobObject', api.getLastError());

    const security = Buffer.alloc(24);
    security.writeUInt32LE(24, 0);
    security.writeUInt32LE(1, 16);
    nulHandle = api.createFileW(
      'NUL',
      GENERIC_READ,
      FILE_SHARE_READ | FILE_SHARE_WRITE,
      security,
      OPEN_EXISTING,
      0,
      null,
    );
    if (isInvalidHandle(api, nulHandle))
      throw new Win32AclError('CreateFileW', api.getLastError(), 'NUL');

    const stdoutHandle = api.getStdHandle(STD_OUTPUT_HANDLE);
    const stderrHandle = api.getStdHandle(STD_ERROR_HANDLE);
    if (isInvalidHandle(api, stdoutHandle) || isInvalidHandle(api, stderrHandle))
      throw new Win32AclError('GetStdHandle', api.getLastError());
    // Electron GUI 主进程及无控制台宿主下，Low IL 受限子进程无法自行创建新控制台（0xC0000142）；
    // 在读取原管道 stdout/stderr 句柄之后、创建受限子进程之前，以中完整性辅助进程创建隐藏控制台并设为 UTF-8（65001）。
    if (isNullPtr(api, api.getConsoleWindow()) && api.allocConsole() !== 0) {
      const hwnd = api.getConsoleWindow();
      if (!isNullPtr(api, hwnd)) api.showWindow(hwnd, SW_HIDE);
    }
    api.setConsoleCP(65001);
    api.setConsoleOutputCP(65001);
    if (api.setHandleInformation(stdoutHandle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) === 0)
      throw new Win32AclError('SetHandleInformation', api.getLastError(), 'stdout');
    if (api.setHandleInformation(stderrHandle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) === 0)
      throw new Win32AclError('SetHandleInformation', api.getLastError(), 'stderr');

    const handleList = Buffer.alloc(24);
    handleList.writeBigUInt64LE(ptrAddress(api, nulHandle), 0);
    handleList.writeBigUInt64LE(ptrAddress(api, stdoutHandle), 8);
    handleList.writeBigUInt64LE(ptrAddress(api, stderrHandle), 16);

    const sizeSlot = Buffer.alloc(8);
    api.initializeProcThreadAttributeList(null, 1, 0, sizeSlot);
    const listSize = Number(sizeSlot.readBigUInt64LE(0));
    if (listSize <= 0 || listSize > 65536)
      throw new Win32AclError('InitializeProcThreadAttributeList', api.getLastError());
    attrList = Buffer.alloc(listSize);
    if (api.initializeProcThreadAttributeList(attrList, 1, 0, sizeSlot) === 0)
      throw new Win32AclError('InitializeProcThreadAttributeList', api.getLastError());
    if (
      api.updateProcThreadAttribute(
        attrList,
        0,
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        handleList,
        handleList.length,
        null,
        null,
      ) === 0
    )
      throw new Win32AclError('UpdateProcThreadAttribute', api.getLastError());

    const startup = Buffer.alloc(112);
    startup.writeUInt32LE(112, 0); // cb = sizeof(STARTUPINFOEXW)
    startup.writeUInt32LE(STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW, 60);
    startup.writeUInt16LE(SW_HIDE, 64);
    startup.writeBigUInt64LE(ptrAddress(api, nulHandle), 80);
    startup.writeBigUInt64LE(ptrAddress(api, stdoutHandle), 88);
    startup.writeBigUInt64LE(ptrAddress(api, stderrHandle), 96);
    startup.writeBigUInt64LE(ptrAddress(api, attrList), 104);

    const cmdBuffer = Buffer.from(`${options.commandLine}\0`, 'utf16le');
    const processInfo = Buffer.alloc(24);
    if (
      api.createProcessAsUserW(
        token,
        options.applicationName,
        cmdBuffer,
        null,
        null,
        1,
        EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED,
        null,
        options.cwd,
        startup,
        processInfo,
      ) === 0
    )
      throw new Win32AclError('CreateProcessAsUserW', api.getLastError());

    processHandle = api.koffi.decode(processInfo.subarray(0, 8), 'void *');
    threadHandle = api.koffi.decode(processInfo.subarray(8, 16), 'void *');
    const pid = processInfo.readUInt32LE(16);

    if (api.assignProcessToJobObject(jobHandle, processHandle) === 0)
      throw new Win32AclError('AssignProcessToJobObject', api.getLastError());
    const inJobSlot = Buffer.alloc(4);
    if (api.isProcessInJob(processHandle, jobHandle, inJobSlot) === 0)
      throw new Win32AclError('IsProcessInJob', api.getLastError());
    if (inJobSlot.readInt32LE(0) === 0)
      throw new Win32AclError('IsProcessInJob', 0, 'job-membership-unconfirmed');
    if (api.resumeThread(threadHandle) === 0xffffffff)
      throw new Win32AclError('ResumeThread', api.getLastError());
    started = true;

    api.closeHandle(threadHandle);
    threadHandle = null;
    api.closeHandle(nulHandle);
    nulHandle = null;
    api.deleteProcThreadAttributeList(attrList);
    attrList = null;

    let disposed = false;
    return {
      pid,
      jobHandle,
      processHandle,
      dispose() {
        if (disposed) return;
        disposed = true;
        api.closeHandle(processHandle);
        api.closeHandle(jobHandle);
      },
    };
  } catch (error) {
    if (!started && processHandle && !isNullPtr(api, processHandle)) {
      api.terminateProcess(processHandle, 125);
      api.waitForSingleObject(processHandle, 10_000);
    }
    if (threadHandle && !isNullPtr(api, threadHandle)) api.closeHandle(threadHandle);
    if (processHandle && !isNullPtr(api, processHandle)) api.closeHandle(processHandle);
    if (nulHandle && !isInvalidHandle(api, nulHandle)) api.closeHandle(nulHandle);
    if (attrList) api.deleteProcThreadAttributeList(attrList);
    api.terminateJobObject(jobHandle, 137);
    api.closeHandle(jobHandle);
    throw error;
  }
}

export function queryJobActiveProcesses(api: Win32Bindings, jobHandle: NativePtr): number {
  const accounting = Buffer.alloc(48);
  if (
    api.queryInformationJobObject(
      jobHandle,
      JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION,
      accounting,
      accounting.length,
      null,
    ) === 0
  )
    throw new Win32AclError('QueryInformationJobObject', api.getLastError());
  return accounting.readUInt32LE(40);
}

export function terminateJobTree(api: Win32Bindings, jobHandle: NativePtr): void {
  if (api.terminateJobObject(jobHandle, 137) === 0)
    throw new Win32AclError('TerminateJobObject', api.getLastError());
}

export function readProcessExitCode(api: Win32Bindings, processHandle: NativePtr): number | null {
  const slot = Buffer.alloc(4);
  if (api.getExitCodeProcess(processHandle, slot) === 0)
    throw new Win32AclError('GetExitCodeProcess', api.getLastError());
  const code = slot.readUInt32LE(0);
  return code === STILL_ACTIVE ? null : code | 0;
}
