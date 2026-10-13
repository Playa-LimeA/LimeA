import { randomUUID } from 'node:crypto';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { ChatServiceError } from '../conversations/errors.ts';

/** 目录只来自主进程原生选择器；运行创建后使用已保存的固定范围。 */
export function createSessionWorkspace(
  store: ConversationStore,
  canonicalize: (path: string) => Promise<string>,
) {
  return async (sessionId: string | null, path: string) => {
    let root: string;
    try {
      root = await canonicalize(path);
    } catch {
      throw new ChatServiceError('workspace-invalid', '所选目录不可用');
    }
    const id = sessionId ?? randomUUID();
    if (!sessionId) await store.createSession({ sessionId: id, title: '新会话' });
    return store.setSessionWorkspace({ sessionId: id, workspaceRoot: root });
  };
}
