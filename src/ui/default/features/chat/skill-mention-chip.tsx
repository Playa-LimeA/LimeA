import { Sparkle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function SkillMentionChip({
  name,
  label,
  onRemove,
}: {
  name: string;
  label: string;
  onRemove?: (() => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  return (
    <span
      className="conversation-command-chip skill-mention-chip"
      contentEditable={false}
      title={name}
    >
      {onRemove ? (
        <button
          type="button"
          className="conversation-command-chip-remove"
          aria-label={t('chat.skillMentions.remove', { name: label })}
          title={t('chat.skillMentions.remove', { name: label })}
          onClick={onRemove}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Sparkle aria-hidden="true" className="conversation-command-chip-icon size-icon-sm" />
          <X aria-hidden="true" className="conversation-command-chip-close size-icon-sm" />
        </button>
      ) : (
        <Sparkle aria-hidden="true" className="size-icon-sm" />
      )}
      <span>{label}</span>
    </span>
  );
}
