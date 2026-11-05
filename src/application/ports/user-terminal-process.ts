import type { ShellSnapshot } from '../../shared/contracts/commands.ts';
export interface UserTerminalProcess {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  read(cursor?: number): Promise<{ data: string; cursor: number; reset: boolean }>;
  snapshot(): Promise<string>;
  close(): Promise<void>;
  done: Promise<number>;
  dispose(): void;
}
export type SpawnUserTerminal = (shell: ShellSnapshot, cwd: string) => UserTerminalProcess;
