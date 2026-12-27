import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useState } from 'react';
import { conversationCommandIcons } from './conversation-command-chip';
import { useTranslation } from 'react-i18next';
import type { ChatApi, ChatConversationBranch } from '../../../../shared/contracts/chat';

/**
 * 分支会话顶部的来源提示。分支持有自己的历史，这里只做溯源导航：
 * 来源会话已归档或不可用时仍显示提示，但不提供跳转。
 */
export function ConversationBranchNotice({
  services,
  sessionId,
  onOpenSource,
}: {
  services: Pick<ChatApi, 'getConversationBranch'>;
  sessionId: string | null;
  onOpenSource: (sessionId: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [branch, setBranch] = useState<{
    sessionId: string;
    source: ChatConversationBranch | null;
  } | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    let disposed = false;
    services
      .getConversationBranch(sessionId)
      .then((source) => {
        if (!disposed) setBranch({ sessionId, source });
      })
      .catch(() => {
        if (!disposed) setBranch({ sessionId, source: null });
      });
    return () => {
      disposed = true;
    };
  }, [services, sessionId]);
  const source = branch?.sessionId === sessionId ? branch.source : null;
  if (!source) return null;
  return (
    <div className="conversation-branch-notice" role="note">
      <ScrapbookIcon {...conversationCommandIcons.branch} className="size-icon-sm" />
      {source.sourceTitle === null ? (
        <span>{t('chat.branch.sourceMissing')}</span>
      ) : (
        <button
          type="button"
          title={t('chat.branch.openSource')}
          onClick={() => onOpenSource(source.sourceSessionId)}
        >
          {t('chat.branch.from', { title: source.sourceTitle })}
        </button>
      )}
    </div>
  );
}
