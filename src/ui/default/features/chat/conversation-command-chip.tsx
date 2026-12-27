import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Minimize2, GitBranch, MessageSquareQuote, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ConversationCommandId } from '../../../../shared/contracts/conversation-commands';

export const conversationCommandIcons = {
  compact: { name: 'compact-context', fallback: Minimize2 },
  branch: { name: 'branch-chat', fallback: GitBranch },
  'side-chat': { name: 'side-chat', fallback: MessageSquareQuote },
} as const;

export function ConversationCommandChip({
  command,
  onRemove,
}: {
  command: ConversationCommandId;
  onRemove?: (() => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  const icon = conversationCommandIcons[command];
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
          <ScrapbookIcon {...icon} className="conversation-command-chip-icon size-icon-sm" />
          <X aria-hidden="true" className="conversation-command-chip-close size-icon-sm" />
        </button>
      ) : (
        <ScrapbookIcon {...icon} className="size-icon-sm" />
      )}
      <span>{t(`chat.conversationCommands.${command}`)}</span>
    </span>
  );
}
