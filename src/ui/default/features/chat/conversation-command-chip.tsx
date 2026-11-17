import { Minimize2, GitBranch, MessageSquareQuote, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ConversationCommandId } from '../../../../shared/contracts/conversation-commands';

export const conversationCommandIcons = {
  compact: Minimize2,
  branch: GitBranch,
  'side-chat': MessageSquareQuote,
};

export function ConversationCommandChip({
  command,
  onRemove,
}: {
  command: ConversationCommandId;
  onRemove?: (() => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  const Icon = conversationCommandIcons[command];
  return (
    <span
      className="conversation-command-chip"
      contentEditable={false}
      title={t(`chat.conversationCommands.${command}Description`)}
    >
      {onRemove ? (
        <button
          type="button"
          className="conversation-command-chip-remove"
          aria-label={t('chat.conversationCommands.remove')}
          title={t('chat.conversationCommands.remove')}
          onClick={onRemove}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Icon aria-hidden="true" className="conversation-command-chip-icon size-icon-sm" />
          <X aria-hidden="true" className="conversation-command-chip-close size-icon-sm" />
        </button>
      ) : (
        <Icon aria-hidden="true" className="size-icon-sm" />
      )}
      <span>{t(`chat.conversationCommands.${command}`)}</span>
    </span>
  );
}
