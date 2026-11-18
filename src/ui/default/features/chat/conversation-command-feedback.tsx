import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import type { ConversationCommandReceipt } from '../../../../shared/contracts/conversation-commands';
import { Button } from '../../components/ui/button';
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from '../../components/ui/item';

export function ConversationCommandFeedback({
  error,
  unknown,
  retryable,
  busy,
  onCheck,
  onRetry,
}: {
  error: string | null;
  unknown: string | null;
  retryable: ConversationCommandReceipt | undefined;
  busy: boolean;
  onCheck(): void;
  onRetry(): void;
}) {
  const { t } = useTranslation('shell');
  const errorLabels = {
    'conversation-command-anchor-missing': 'anchorMissing',
    'model-not-configured': 'modelRequired',
    'session-busy': 'targetBusy',
    'side-chat-busy': 'targetBusy',
    'session-missing': 'noSession',
    'side-chat-unavailable': 'modeUnavailable',
    'conversation-command-source-invalid': 'commandUnavailable',
    'request-key-conflict': 'commandConflict',
    'knowledge-context-unavailable': 'knowledgeConflict',
    'conversation-command-input-context': 'knowledgeConflict',
  } as const;
  const errorLabel = (code: string) =>
    t(
      `chat.conversationCommands.${errorLabels[code as keyof typeof errorLabels] ?? (['unknown', 'loadFailed'].includes(code) ? code : 'failed')}`,
    );

  if (!error) return null;
  const branchPrepared =
    retryable?.command === 'branch' && retryable.targetCreated && retryable.content;
  const checkable = unknown || error === 'loadFailed';
  return (
    <Item
      variant="outline"
      size="sm"
      className="chat-request-notice conversation-command-notice"
      role="alert"
    >
      <ItemMedia>
        <CircleAlert className="size-icon-sm" aria-hidden="true" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span>
            {branchPrepared ? t('chat.conversationCommands.branchUnsent') : errorLabel(error)}
          </span>
          {branchPrepared && Object.hasOwn(errorLabels, error) && (
            <span className="chat-request-notice-detail">{errorLabel(error)}</span>
          )}
        </ItemTitle>
      </ItemContent>
      {(checkable || retryable) && (
        <ItemActions>
          {checkable ? (
            <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onCheck}>
              {t('chat.conversationCommands.check')}
            </Button>
          ) : (
            <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onRetry}>
              {t('chat.conversationCommands.retry')}
            </Button>
          )}
        </ItemActions>
      )}
    </Item>
  );
}
