import type { TerminalRecord } from '../../shared/contracts/terminal.ts';
export interface TerminalStore {
  listUserTerminals(sessionId: string): Promise<TerminalRecord[]>;
  saveUserTerminal(record: TerminalRecord): Promise<void>;
  recoverUserTerminals(): Promise<void>;
}
