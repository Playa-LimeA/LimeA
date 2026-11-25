import type { ReactNode } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export const teamDetailsPanelId = 'team-conversation-details';

export function TeamDetailsPanel({
  id = teamDetailsPanelId,
  label,
  closeLabel,
  onClose,
  children,
}: {
  id?: string;
  label: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside
      id={id}
      aria-label={label}
      className="team-badge-panel"
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          !event.currentTarget.contains(event.target as Node) ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229
        )
          return;
        event.stopPropagation();
        onClose();
      }}
    >
      <button
        className="team-badge-close"
        type="button"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </button>
      {children}
    </aside>
  );
}

export function TeamLibraryEmpty() {
  const { t } = useTranslation('shell');
  return (
    <p className="team-library-empty">
      <FolderOpen aria-hidden="true" />
      {t('chat.team.emptyLibrary')}
    </p>
  );
}
