import type { DatabaseSync } from 'node:sqlite';
import type { TerminalRecord } from '../../shared/contracts/terminal.ts';
export function createUserTerminalRepositories(db: DatabaseSync) {
  return {
    listUserTerminals(sessionId: string): TerminalRecord[] {
      return db
        .prepare('SELECT value FROM user_terminals WHERE session_id = ? ORDER BY created_at')
        .all(sessionId)
        .map((row) => JSON.parse(String(row.value)) as TerminalRecord);
    },
    saveUserTerminal(record: TerminalRecord): void {
      const result = db
        .prepare(
          `INSERT INTO user_terminals(terminal_id, session_id, created_at, value) VALUES (?, ?, ?, ?)
        ON CONFLICT(terminal_id) DO UPDATE SET value = excluded.value WHERE user_terminals.session_id = excluded.session_id`,
        )
        .run(record.terminalId, record.sessionId, record.createdAt, JSON.stringify(record));
      if (result.changes !== 1) throw new Error('Terminal belongs to another session');
    },
    recoverUserTerminals(): void {
      db.prepare(
        `UPDATE user_terminals SET value = json_set(value, '$.status', 'interrupted') WHERE json_extract(value, '$.status') IN ('starting', 'running', 'stopping')`,
      ).run();
    },
  };
}
