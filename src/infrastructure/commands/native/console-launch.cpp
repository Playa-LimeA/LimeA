// Windows CMD parses its startup command using the initial console code page.
// Initialize a hidden UTF-8 console before creating CMD; all descendants remain
// inside the enclosing MXC container or Windows Job Object.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>

static int failure(const char* operation) {
  fprintf(stderr, "[LimeA console] %s: %lu\n", operation, GetLastError());
  return 125;
}

int wmain(int argc, wchar_t** argv) {
  if (argc != 3) return 125;
  wchar_t stage[2];
  bool initialized = GetEnvironmentVariableW(L"LIMEA_CONSOLE_BOOTSTRAP", stage, 2) == 1 && stage[0] == L'1';
  wchar_t own[32768];
  DWORD length = GetModuleFileNameW(nullptr, own, 32768);
  if (!length || length >= 32768) return failure("GetModuleFileNameW");
  if (!initialized) {
    if (!SetEnvironmentVariableW(L"LIMEA_CONSOLE_BOOTSTRAP", L"1")) return failure("SetEnvironmentVariableW");
  } else {
    SetEnvironmentVariableW(L"LIMEA_CONSOLE_BOOTSTRAP", nullptr);
    if (!SetConsoleCP(CP_UTF8) || !SetConsoleOutputCP(CP_UTF8)) return failure("SetConsoleCP");
  }
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  startup.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
  startup.wShowWindow = SW_HIDE;
  startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION child{};
  if (!CreateProcessW(initialized ? argv[1] : own, initialized ? argv[2] : GetCommandLineW(),
      nullptr, nullptr, TRUE, initialized ? 0 : CREATE_NEW_CONSOLE, nullptr, nullptr, &startup, &child))
    return failure("CreateProcessW");
  DWORD code = 125;
  bool exited = WaitForSingleObject(child.hProcess, INFINITE) == WAIT_OBJECT_0
    && GetExitCodeProcess(child.hProcess, &code);
  CloseHandle(child.hThread);
  CloseHandle(child.hProcess);
  return exited ? static_cast<int>(code) : failure("WaitForSingleObject");
}
