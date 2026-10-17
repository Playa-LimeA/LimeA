import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const BOOT_QUERY_TIMEOUT_MS = 5000;
const exec = promisify(execFile);

export function createWindowsBootReader(): () => Promise<number | null> {
  let saved: Promise<number | null> | undefined;
  return () =>
    (saved ??= (async () => {
      if (process.platform !== 'win32') return null;
      try {
        const result = await exec(
          join(
            process.env['SystemRoot'] ?? 'C:\\Windows',
            'System32/WindowsPowerShell/v1.0/powershell.exe',
          ),
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '([DateTimeOffset](Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime).ToUnixTimeMilliseconds()',
          ],
          { windowsHide: true, timeout: BOOT_QUERY_TIMEOUT_MS, maxBuffer: 1024 },
        );
        const value = Number(result.stdout.trim());
        return Number.isSafeInteger(value) && value > 0 && value <= Date.now() ? value : null;
      } catch {
        return null;
      }
    })());
}
