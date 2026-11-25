import type { DatabaseSync } from 'node:sqlite';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { isTeamHostInput, isTeamUserRun } from '../../shared/contracts/team-notice.ts';
import type { MemoryWriteTool } from '../../shared/contracts/tools/memory.ts';

/** Read the actual persisted foreground input, never model history or a tool-provided quote. */
export function directMemoryUserInput(db: DatabaseSync, runId: string): string | null {
  const row = db
    .prepare(
      "SELECT r.session_id,r.request_key,r.input_message_id,m.content FROM runs r JOIN messages m ON m.message_id=r.input_message_id AND m.session_id=r.session_id AND m.role='user' WHERE r.run_id=? AND r.status='running' AND r.source='user' AND r.conversation_mode IN ('work','chat','learn') AND NOT EXISTS (SELECT 1 FROM run_origins o WHERE o.run_id=r.run_id) AND NOT EXISTS (SELECT 1 FROM side_chats s WHERE s.side_session_id=r.session_id) AND NOT EXISTS (SELECT 1 FROM team_work_tasks t WHERE t.work_run_id=r.run_id)",
    )
    .get(runId);
  if (!row || typeof row['content'] !== 'string') return null;
  if (String(row['request_key']).startsWith('team-work-dispatch:')) return null;
  if (
    isTeamDirectSession(String(row['session_id'])) &&
    (!isTeamUserRun(String(row['request_key'])) || isTeamHostInput(String(row['input_message_id'])))
  )
    return null;
  return row['content'];
}

function unquote(value: string): string {
  const text = value.trim();
  const pairs = [
    ['“', '”'],
    ['「', '」'],
    ['『', '』'],
    ['"', '"'],
  ] as const;
  const quoted = pairs.some(([left, right]) => text.startsWith(left) && text.endsWith(right));
  return quoted ? text.slice(1, -1).trim() : text;
}

export function requestedMemoryWrite(
  message: string,
): { name: MemoryWriteTool; text: string } | null {
  const line = message.trim();
  if (!line || /[\r\n]/u.test(line)) return null;
  const replacement =
    /^(?:(?:请|帮我)\s*)?把([^，。！？]{1,80}?)(?:改成|改为|更正为)\s*[:：，,]?\s*(.+)$/u.exec(
      line,
    );
  const update =
    replacement && /记忆|偏好|记住的/u.test(replacement[1]!)
      ? replacement[2]
      : (/^(?:(?:请|帮我)\s*)?(?:更正|更新|修改)(?:这条|那条|刚才那条|我的)?(?:记忆|偏好)(?:为|成|[:：，,])\s*[:：，,]?\s*(.+)$/u.exec(
          line,
        )?.[1] ??
        /^(?:please\s+)?(?:update|change|correct)\s+(?:my\s+|that\s+|the\s+)?(?:memory|preference)\b.{0,80}?(?:\s+to\s+|[:：]\s*)(.+)$/iu.exec(
          line,
        )?.[1]);
  const remember =
    /^(?:(?:请|帮我)\s*)?记住(?:一下)?\s*[:：，,]?\s*(.+)$/u.exec(line) ??
    /^(?:please\s+)?remember\b(?:\s+that\b)?\s*[:：,]?\s*(.+)$/iu.exec(line);
  const text = unquote(update ?? remember?.[1] ?? '');
  if (!text || /^(?:一下|这条|那条|这些|以上|了吗)$|^[（(]|[?？]$/u.test(text)) return null;
  return { name: update ? 'UpdateMemory' : 'Remember', text };
}
