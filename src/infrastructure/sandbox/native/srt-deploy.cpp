// Deploys only the embedded x64 srt-win build to a machine-protected, hash-named directory.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <sddl.h>
#include <shellapi.h>
#include <shlobj.h>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <vector>
#include "srt-payload.h"

namespace {
constexpr int kFailure = 1, kCancelled = 10, kMissing = 20,
  kInstallBusy = 22, kInstallTimedOut = 23;
constexpr DWORD kProvisionTimeoutMs = 120000;
static_assert(sizeof(kSrtSha256) / sizeof(wchar_t) == 65);
struct Failure { const char* operation; DWORD code; };
[[noreturn]] void fail(const char* operation, DWORD code = GetLastError()) {
  throw Failure{operation, code};
}
struct Close { void operator()(HANDLE h) const { CloseHandle(h); } };
using Handle = std::unique_ptr<void, Close>;
struct LocalFreePtr { void operator()(void* p) const { LocalFree(p); } };
using Local = std::unique_ptr<void, LocalFreePtr>;

std::wstring knownFolder(REFKNOWNFOLDERID id) {
  PWSTR raw = nullptr;
  HRESULT hr = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, nullptr, &raw);
  if (FAILED(hr)) fail("known folder", static_cast<DWORD>(hr));
  std::wstring path(raw);
  CoTaskMemFree(raw);
  return path;
}

bool elevated() {
  HANDLE raw = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw)) fail("open token");
  Handle token(raw);
  TOKEN_ELEVATION info{};
  DWORD length = 0;
  if (!GetTokenInformation(token.get(), TokenElevation, &info, sizeof(info), &length))
    fail("read elevation");
  return info.TokenIsElevated != 0;
}

int waitForChild(HANDLE child) {
  DWORD code = 0;
  if (WaitForSingleObject(child, INFINITE) != WAIT_OBJECT_0 || !GetExitCodeProcess(child, &code))
    fail("wait for child");
  return static_cast<int>(code);
}

struct LockedImage {
  std::wstring path;
  Handle file;
};

LockedImage lockImage() {
  wchar_t path[32768];
  DWORD count = GetModuleFileNameW(nullptr, path, ARRAYSIZE(path));
  if (!count || count >= ARRAYSIZE(path)) fail("locate deployer");
  HANDLE raw = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
    FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  if (raw == INVALID_HANDLE_VALUE) fail("lock deployer");
  Handle file(raw);
  BY_HANDLE_FILE_INFORMATION info{};
  if (!GetFileInformationByHandle(raw, &info)) fail("inspect deployer");
  if (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))
    fail("unexpected deployer path type", ERROR_ACCESS_DENIED);
  return {path, std::move(file)};
}

int requestElevation(const LockedImage& self) {
  wchar_t system[MAX_PATH];
  DWORD count = GetSystemDirectoryW(system, ARRAYSIZE(system));
  if (!count || count >= ARRAYSIZE(system)) fail("locate system directory");
  SHELLEXECUTEINFOW request{};
  request.cbSize = sizeof(request);
  request.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
  request.lpVerb = L"runas";
  request.lpFile = self.path.c_str();
  request.lpParameters = L"--deploy-and-install";
  request.lpDirectory = system;
  request.nShow = SW_HIDE;
  if (!ShellExecuteExW(&request)) {
    const DWORD code = GetLastError();
    if (code == ERROR_CANCELLED) return kCancelled;
    fail("request elevation", code);
  }
  Handle child(request.hProcess);
  if (!child) fail("missing elevated process", ERROR_INVALID_HANDLE);
  return waitForChild(child.get());
}

struct Payload { const BYTE* bytes; DWORD size; };
Payload payload() {
  HRSRC resource = FindResourceW(nullptr, MAKEINTRESOURCEW(101), MAKEINTRESOURCEW(10));
  if (!resource) fail("find embedded helper");
  DWORD size = SizeofResource(nullptr, resource);
  HGLOBAL loaded = LoadResource(nullptr, resource);
  if (!size || !loaded) fail("load embedded helper");
  auto bytes = static_cast<BYTE*>(LockResource(loaded));
  if (!bytes) fail("read embedded helper");
  BYTE digest[32];
  if (BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0, bytes, size, digest, sizeof(digest)) < 0)
    fail("hash embedded helper", ERROR_INVALID_DATA);
  constexpr wchar_t hex[] = L"0123456789abcdef";
  for (size_t i = 0; i < sizeof(digest); ++i) {
    if (hex[digest[i] >> 4] != kSrtSha256[2*i] || hex[digest[i] & 15] != kSrtSha256[2*i+1])
      fail("unexpected embedded helper", ERROR_INVALID_DATA);
  }
  return {bytes, size};
}

// Only these principals may control an ancestor or grant new write access.
bool trusted(PSID sid) {
  if (IsWellKnownSid(sid, WinLocalSystemSid) || IsWellKnownSid(sid, WinBuiltinAdministratorsSid))
    return true;
  static const Local installer([] {
    PSID out = nullptr;
    if (!ConvertStringSidToSidW(
      L"S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", &out))
      fail("resolve TrustedInstaller");
    return out;
  }());
  return EqualSid(sid, installer.get()) != FALSE;
}

// The system volume root may grant the right to create siblings. It may not
// grant deletion or replacement of a pinned child. Program Files itself must
// also prohibit new files/directories from untrusted principals.
void validateSystemDirectory(HANDLE handle, bool programFiles) {
  PSID owner = nullptr;
  PACL acl = nullptr;
  PSECURITY_DESCRIPTOR raw = nullptr;
  DWORD error = GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION |
    DACL_SECURITY_INFORMATION, &owner, nullptr, &acl, nullptr, &raw);
  if (error) fail("read system directory permissions", error);
  Local descriptor(raw);
  if (!owner || !trusted(owner) || !acl || !IsValidAcl(acl)) fail("unsafe system directory", ERROR_ACCESS_DENIED);
  DWORD dangerous = DELETE | WRITE_DAC | WRITE_OWNER | FILE_DELETE_CHILD |
    FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA | GENERIC_ALL | GENERIC_WRITE;
  if (programFiles) dangerous |= FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY;
  for (WORD i = 0; i < acl->AceCount; ++i) {
    void* data = nullptr;
    if (!GetAce(acl, i, &data)) fail("read system directory rule");
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(data);
    if (ace->Header.AceFlags & INHERIT_ONLY_ACE || ace->Header.AceType == ACCESS_DENIED_ACE_TYPE)
      continue;
    if (ace->Header.AceType != ACCESS_ALLOWED_ACE_TYPE ||
        ((ace->Mask & dangerous) && !trusted(&ace->SidStart)))
      fail("unsafe system directory rule", ERROR_ACCESS_DENIED);
  }
}

Local managedPermissions(bool directory) {
  // srt-win provisions its sandbox account as a member of BUILTIN\Users.
  const wchar_t* text = directory
    ? L"O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;BU)"
    : L"O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)";
  PSECURITY_DESCRIPTOR raw = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &raw, nullptr))
    fail("create helper permissions");
  return Local(raw);
}

// Check both the permitted principals and the complete access masks. Additional
// ACEs, including an inheritable ACE for newly created children, are rejected.
void validateManaged(HANDLE handle, bool directory) {
  PSID owner = nullptr;
  PACL actual = nullptr;
  PSECURITY_DESCRIPTOR raw = nullptr;
  DWORD error = GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION |
    DACL_SECURITY_INFORMATION, &owner, nullptr, &actual, nullptr, &raw);
  if (error) fail("read helper permissions", error);
  Local descriptor(raw);
  SECURITY_DESCRIPTOR_CONTROL control;
  DWORD revision;
  if (!owner || !IsWellKnownSid(owner, WinBuiltinAdministratorsSid) || !actual ||
      !IsValidAcl(actual) || actual->AceCount != 3 ||
      !GetSecurityDescriptorControl(raw, &control, &revision) || !(control & SE_DACL_PROTECTED))
    fail("unexpected helper permissions", ERROR_ACCESS_DENIED);
  unsigned principals = 0;
  for (WORD i = 0; i < actual->AceCount; ++i) {
    void* data = nullptr;
    if (!GetAce(actual, i, &data)) fail("read helper rule");
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(data);
    BYTE flags = directory ? OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE : 0;
    if (ace->Header.AceType != ACCESS_ALLOWED_ACE_TYPE || ace->Header.AceFlags != flags)
      fail("unexpected helper rule", ERROR_ACCESS_DENIED);
    PSID sid = &ace->SidStart;
    if (IsWellKnownSid(sid, WinLocalSystemSid) && ace->Mask == FILE_ALL_ACCESS) principals |= 1;
    if (IsWellKnownSid(sid, WinBuiltinAdministratorsSid) && ace->Mask == FILE_ALL_ACCESS) principals |= 2;
    if (IsWellKnownSid(sid, WinBuiltinUsersSid) &&
        ace->Mask == (FILE_GENERIC_READ | FILE_GENERIC_EXECUTE)) principals |= 4;
  }
  if (principals != 7) fail("unexpected helper principals", ERROR_ACCESS_DENIED);
}

Handle openPath(const std::wstring& path, bool directory) {
  HANDLE raw = CreateFileW(path.c_str(), READ_CONTROL | (directory ? FILE_READ_ATTRIBUTES : GENERIC_READ),
    directory ? FILE_SHARE_READ | FILE_SHARE_WRITE : FILE_SHARE_READ, nullptr, OPEN_EXISTING,
    FILE_FLAG_OPEN_REPARSE_POINT | (directory ? FILE_FLAG_BACKUP_SEMANTICS : 0), nullptr);
  if (raw == INVALID_HANDLE_VALUE) {
    DWORD error = GetLastError();
    if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) return {};
    fail("open protected path", error);
  }
  Handle handle(raw);
  BY_HANDLE_FILE_INFORMATION info{};
  if (!GetFileInformationByHandle(raw, &info)) fail("inspect protected path");
  if ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
      ((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) != directory ||
      (!directory && info.nNumberOfLinks != 1))
    fail("unexpected protected path type", ERROR_ACCESS_DENIED);
  return handle;
}

void writePayload(const std::wstring& directory, const std::wstring& destination, Payload payload) {
  GUID id{};
  wchar_t name[40];
  if (FAILED(CoCreateGuid(&id)) || !StringFromGUID2(id, name, ARRAYSIZE(name)))
    fail("create staging name", ERROR_INVALID_DATA);
  const std::wstring temporary = directory + L"\\" + name + L".tmp";
  Local descriptor = managedPermissions(false);
  SECURITY_ATTRIBUTES sa{sizeof(sa), descriptor.get(), FALSE};
  HANDLE raw = CreateFileW(temporary.c_str(), GENERIC_WRITE, 0, &sa, CREATE_NEW,
    FILE_ATTRIBUTE_NORMAL, nullptr);
  if (raw == INVALID_HANDLE_VALUE) fail("create staged helper");
  Handle staged(raw);
  try {
    DWORD written;
    if (!WriteFile(raw, payload.bytes, payload.size, &written, nullptr) || written != payload.size ||
        !FlushFileBuffers(raw)) fail("write staged helper");
    staged.reset();
    if (MoveFileExW(temporary.c_str(), destination.c_str(), MOVEFILE_WRITE_THROUGH)) return;
    DWORD error = GetLastError();
    if (error != ERROR_ALREADY_EXISTS && error != ERROR_FILE_EXISTS)
      fail("publish staged helper", error);
    // A simultaneous installer won. The caller validates the winner.
  } catch (...) {
    staged.reset();
    DeleteFileW(temporary.c_str());
    throw;
  }
  DeleteFileW(temporary.c_str());
}

struct Helper {
  std::wstring product, directory, path;
  std::vector<Handle> ancestors;
  Handle file;
};

Helper protectedHelper(bool create, Payload payload) {
  Helper target;
  auto base = knownFolder(FOLDERID_ProgramFilesX64);
  if (base.size() <= 3 || base[1] != L':' || base[2] != L'\\' ||
      GetDriveTypeW(base.substr(0, 3).c_str()) != DRIVE_FIXED)
    fail("invalid Program Files volume", ERROR_BAD_PATHNAME);
  size_t length = 3;
  while (true) {
    Handle ancestor = openPath(base.substr(0, length), true);
    if (!ancestor) fail("system directory missing", ERROR_PATH_NOT_FOUND);
    validateSystemDirectory(ancestor.get(), length == base.size());
    target.ancestors.push_back(std::move(ancestor));
    if (length == base.size()) break;
    size_t next = base.find(L'\\', length == 3 ? length : length + 1);
    length = next == std::wstring::npos ? base.size() : next;
  }
  target.directory = base;
  target.product = base + L"\\LimeA Sandbox";
  for (const wchar_t* part : {L"LimeA Sandbox", static_cast<const wchar_t*>(kSrtSha256)}) {
    target.directory += L"\\";
    target.directory += part;
    Handle dir = openPath(target.directory, true);
    if (!dir && create) {
      Local descriptor = managedPermissions(true);
      SECURITY_ATTRIBUTES sa{sizeof(sa), descriptor.get(), FALSE};
      if (!CreateDirectoryW(target.directory.c_str(), &sa) && GetLastError() != ERROR_ALREADY_EXISTS)
        fail("create protected directory");
      dir = openPath(target.directory, true);
      if (!dir) fail("open newly created directory", ERROR_PATH_NOT_FOUND);
    }
    if (!dir) return target;
    validateManaged(dir.get(), true);
    target.ancestors.push_back(std::move(dir));
  }
  target.path = target.directory + L"\\srt-win.exe";
  target.file = openPath(target.path, false);
  if (!target.file && create) {
    writePayload(target.directory, target.path, payload);
    target.file = openPath(target.path, false);
    if (!target.file) fail("open published helper", ERROR_FILE_NOT_FOUND);
  }
  if (!target.file) return target;
  validateManaged(target.file.get(), false);
  LARGE_INTEGER size{};
  if (!GetFileSizeEx(target.file.get(), &size) || size.QuadPart != payload.size)
    fail("unexpected helper length", ERROR_INVALID_DATA);
  BYTE buffer[16384];
  for (DWORD offset = 0; offset < payload.size;) {
    DWORD read, amount = payload.size - offset;
    if (amount > sizeof(buffer)) amount = sizeof(buffer);
    if (!ReadFile(target.file.get(), buffer, amount, &read, nullptr) || amount != read ||
        std::memcmp(buffer, payload.bytes + offset, amount))
      fail("unexpected helper payload", ERROR_INVALID_DATA);
    offset += amount;
  }
  return target;
}

void printPath(const std::wstring& path) {
  int count = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path.c_str(), -1, nullptr, 0, nullptr, nullptr);
  if (count <= 1) fail("size UTF-8 helper path");
  std::string utf8(count, '\0');
  if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path.c_str(), -1, utf8.data(), count, nullptr, nullptr))
    fail("encode UTF-8 helper path");
  utf8.back() = '\n';
  DWORD written;
  if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), utf8.data(), count, &written, nullptr) ||
      written != static_cast<DWORD>(count)) fail("print helper path");
}

// Installation affects all users and versions. The kernel releases this lock
// if its owner exits. Only an administrator can create it in the product root.
Handle lockProvisioning(const std::wstring& product) {
  PSECURITY_DESCRIPTOR rawDescriptor = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
    L"O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)", SDDL_REVISION_1, &rawDescriptor, nullptr))
    fail("create install lock permissions");
  Local descriptor(rawDescriptor);
  SECURITY_ATTRIBUTES sa{sizeof(sa), descriptor.get(), FALSE};
  HANDLE raw = CreateFileW((product + L"\\provision.lock").c_str(), GENERIC_READ | GENERIC_WRITE,
    FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_ALWAYS,
    FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  if (raw == INVALID_HANDLE_VALUE) fail("open install lock");
  Handle lock(raw);
  BY_HANDLE_FILE_INFORMATION info{};
  if (!GetFileInformationByHandle(raw, &info)) fail("inspect install lock");
  if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) ||
      info.nNumberOfLinks != 1) fail("unexpected install lock", ERROR_ACCESS_DENIED);
  validateSystemDirectory(raw, true);
  OVERLAPPED lockRange{};
  if (!LockFileEx(raw, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &lockRange)) {
    const DWORD error = GetLastError();
    if (error == ERROR_LOCK_VIOLATION) return {};
    fail("acquire install lock", error);
  }
  return lock;
}

int installSandbox(const Helper& target) {
  auto lock = lockProvisioning(target.product);
  if (!lock) return kInstallBusy;
  // The upstream provisioner uses these machine folders to select its fixed
  // ACL maintenance targets. Do not inherit environment overrides or PATH.
  std::wstring environment;
  for (auto entry : {L"ProgramData=" + knownFolder(FOLDERID_ProgramData),
                     L"PUBLIC=" + knownFolder(FOLDERID_Public),
                     L"SystemRoot=" + knownFolder(FOLDERID_Windows)}) {
    environment += entry;
    environment.push_back(L'\0');
  }
  environment.push_back(L'\0');
  std::wstring command = L"\"" + target.path + L"\" --srt-win install";
  STARTUPINFOW startup{sizeof(startup)};
  PROCESS_INFORMATION child{};
  if (!CreateProcessW(target.path.c_str(), command.data(), nullptr, nullptr, FALSE,
    CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, environment.data(), target.directory.c_str(),
    &startup, &child)) fail("start protected provisioner");
  Handle process(child.hProcess), thread(child.hThread);
  const DWORD completed = WaitForSingleObject(process.get(), kProvisionTimeoutMs);
  if (completed == WAIT_OBJECT_0) return waitForChild(process.get());
  const DWORD waitError = completed == WAIT_FAILED ? GetLastError() : ERROR_TIMEOUT;
  // Termination is asynchronous. Keep the lock and the process handle until
  // Windows has signaled exit, including a race with ordinary process exit.
  TerminateProcess(process.get(), kInstallTimedOut);
  waitForChild(process.get());
  if (completed != WAIT_TIMEOUT) fail("wait for protected provisioner", waitError);
  return kInstallTimedOut;
}
}

int wmain(int argc, wchar_t** argv) {
  try {
    if (argc != 2) return kFailure;
    const bool verify = wcscmp(argv[1], L"--verify") == 0;
    if (!verify && wcscmp(argv[1], L"--deploy-and-install") != 0) return kFailure;
    const auto embedded = payload();
    if (verify) {
      auto target = protectedHelper(false, embedded);
      if (!target.file) return kMissing;
      printPath(target.path);
      return 0;
    }
    // The LimeA backend checks the image digest and pins its path. Hold our
    // own image open through the UAC request and any system preparation.
    auto self = lockImage();
    if (!elevated()) {
      protectedHelper(false, embedded);
      return requestElevation(self);
    }
    auto target = protectedHelper(true, embedded);
    return installSandbox(target);
  } catch (const Failure& failure) {
    std::fprintf(stderr, "[LimeA sandbox] %s (%lu)\n", failure.operation, failure.code);
  } catch (...) {
    std::fputs("[LimeA sandbox] unexpected deployment error\n", stderr);
  }
  return kFailure;
}
