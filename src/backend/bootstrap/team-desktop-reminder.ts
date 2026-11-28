import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import type { CharacterLibraryStore } from '../../application/ports/character-library-store.ts';
import type { ConversationStore } from '../../application/ports/conversation-store.ts';
import type { ChatEvent } from '../../shared/contracts/chat.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import type { TeamDesktopReminder } from '../../shared/contracts/team-desktop-reminder.ts';
import { isTeamScheduleInput } from '../../shared/contracts/team-notice.ts';

type SavedReply = Extract<ChatEvent, { type: 'run-finished' }>;
type ReminderStore = Pick<ConversationStore, 'getRun' | 'getMessage'> &
  Pick<CharacterLibraryStore, 'getRunCharacter'>;

export async function publishTeamDesktopReminder(
  event: SavedReply,
  store: ReminderStore,
  send: (reminder: TeamDesktopReminder) => void,
): Promise<void> {
  if (event.status !== 'completed' || !isTeamDirectSession(event.sessionId)) return;
  let failureCode = 'reminder-read-failed';
  try {
    const run = await store.getRun(event.runId);
    if (
      !run ||
      run.runId !== event.runId ||
      run.status !== 'completed' ||
      run.sessionId !== event.sessionId ||
      run.outputMessageId !== event.messageId ||
      !isTeamScheduleInput(run.inputMessageId)
    )
      return;
    const [message, character] = await Promise.all([
      store.getMessage(event.messageId),
      store.getRunCharacter(event.runId),
    ]);
    if (
      !message ||
      message.messageId !== event.messageId ||
      message.runId !== event.runId ||
      message.sessionId !== event.sessionId ||
      message.status !== 'complete' ||
      message.role !== 'assistant' ||
      message.teamReceiptOnly ||
      teamDirectSessionId(character.characterId) !== event.sessionId
    )
      return;

    // 旧消息可以只有 content。带分块的回复只预览成功尝试留下的最后一段可见正文，避开工具调用前的过渡语。
    const text = message.parts.length
      ? message.parts.findLast(
          (part) => part.kind === 'text' && !part.recoveryExcluded && part.text.trim(),
        )?.text
      : message.content;
    const preview = text?.trim().replace(/\s+/gu, ' ').slice(0, 160);
    if (!preview) return;
    failureCode = 'reminder-send-failed';
    send({
      characterId: character.characterId,
      characterName: character.name ?? '',
      sessionId: event.sessionId,
      messageId: event.messageId,
      preview,
    });
  } catch {
    // 终态已提交。通知失败不重试，不把消息、模型内容或系统错误文本写入日志。
    console.warn('[LimeA] team-desktop-reminder', failureCode);
  }
}
