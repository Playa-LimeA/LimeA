import { spawn } from 'node:child_process';
import { join } from 'node:path';
export interface Config {
  inputGap: {
    show: 'off';
    activate: { quietForMs: number; maxWaitMs: number; events: 'keyboard' };
    useSystemInput: { quietForMs: number; maxWaitMs: number; events: 'all' };
  };
}
export const subprocess = {
  spawn({ argv, cwd }: { argv: string[]; cwd: string; graceMs: number; stdio: unknown }) {
    const exe = join(cwd, 'dsh-cua-windows.exe');
    if (argv[0] !== exe || argv[1] !== '--serve') throw new Error('Invalid computer helper');
    const { SystemRoot, TEMP, TMP, USERPROFILE, LOCALAPPDATA, ProgramData } = process.env;
    const proc = spawn(exe, argv.slice(1), {
      cwd,
      windowsHide: true,
      shell: false,
      stdio: 'pipe',
      env: { SystemRoot, TEMP, TMP, USERPROFILE, LOCALAPPDATA, ProgramData },
    });
    proc.stderr.resume();
    proc.stdin.on('error', () => {});
    const done = new Promise<{ exitCode: number | null; signal: string | null }>((resolve) => {
      proc.once('error', () => resolve({ exitCode: null, signal: null }));
      proc.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
    });
    return {
      stdin: proc.stdin,
      stdout: proc.stdout,
      done,
      terminate: () => proc.kill(),
      waitForExit: async () => {
        await done;
        return proc.exitCode !== null || proc.signalCode !== null;
      },
      collected: { stderr: { readFrom: (_offset: number) => ({ text: '' }) } },
    };
  },
};
export type SubprocessRuntime = typeof subprocess;
export type SubprocessHandle = ReturnType<typeof subprocess.spawn>;
