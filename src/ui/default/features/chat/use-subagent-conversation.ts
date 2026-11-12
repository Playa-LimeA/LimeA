import type { DesktopApi } from '../../../../shared/contracts/app';
import { useSessionConversation } from './use-session-conversation';

/** 子代理内部会话固定为 Work 模式；运行切换时重建订阅以接上新一轮的增量。 */
export function useSubagentConversation(
  services: DesktopApi,
  sessionId: string | null,
  active: boolean,
  runId: string | null,
) {
  return useSessionConversation(services, sessionId, active, {
    conversationMode: 'work',
    reloadKey: runId,
  });
}
