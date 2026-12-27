import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Puzzle, Sparkle, X } from 'lucide-react';
import { useContext, useState } from 'react';
import { PluginCatalogContext } from '../../../../plugins/renderer/tool-presentation';
import type { MentionKind } from '../../../../shared/composer-mention';
import { useTranslation } from 'react-i18next';
import { conversationCommandIcons } from './conversation-command-chip';
import type { ComposerMenuOption } from './composer-command';

export function ComposerOptionIcon({ option }: { option: ComposerMenuOption }) {
  if (option.kind === 'plugin')
    return <ComposerPluginIcon name={option.name} className="size-icon-md" />;
  if (option.kind === 'command')
    return <ScrapbookIcon {...conversationCommandIcons[option.id]} className="size-icon-md" />;
  return <ScrapbookIcon name="skill" fallback={Sparkle} className="size-icon-md" />;
}

function ComposerPluginIcon({ name, className }: { name: string; className: string }) {
  const plugin = useContext(PluginCatalogContext).plugins.find((entry) => entry.id === name);
  const [failed, setFailed] = useState<string[]>([]);
  const url = [plugin?.iconUrl, plugin?.tools?.[0]?.iconUrl].find(
    (url) => url && !failed.includes(url),
  );
  return url ? (
    <img
      className={className}
      src={url}
      alt=""
      onError={() => setFailed((urls) => [...urls, url])}
    />
  ) : (
    <ScrapbookIcon name="plugins" fallback={Puzzle} className={className} aria-hidden="true" />
  );
}

export function ComposerMentionChip({
  kind,
  name,
  label,
  onRemove,
}: {
  kind: MentionKind;
  name: string;
  label: string;
  onRemove?: (() => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  const className = onRemove ? 'conversation-command-chip-icon size-icon-sm' : 'size-icon-sm';
  const icon =
    kind === 'plugin' ? (
      <ComposerPluginIcon name={name} className={className} />
    ) : (
      <ScrapbookIcon name="skill" fallback={Sparkle} aria-hidden="true" className={className} />
    );
  const removeLabel = t(
    kind === 'plugin' ? 'chat.pluginMentions.remove' : 'chat.skillMentions.remove',
    { name: label },
  );
  return (
    <span
      className={`conversation-command-chip ${kind}-mention-chip`}
      contentEditable={false}
      title={name}
    >
      {onRemove ? (
        <button
          type="button"
          className="conversation-command-chip-remove"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {icon}
          <X aria-hidden="true" className="conversation-command-chip-close size-icon-sm" />
        </button>
      ) : (
        icon
      )}
      <span>{label}</span>
    </span>
  );
}
