import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Archive,
  Blocks,
  ChevronDown,
  ClockPlus,
  Folder,
  Hash,
  ListFilter,
  MessageCirclePlus,
  MessageSquare,
  Plus,
  Search,
  Settings,
  TreePalm,
  UserRound,
} from 'lucide-react';
import type { ChatSession } from '../../../../shared/contracts/chat';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';

interface WorkspaceSidebarProps {
  sessions: ChatSession[];
  activeSessionId: string | null;
  isLoading: boolean;
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onOpenSettings: () => void;
}

export function WorkspaceSidebar({
  sessions,
  activeSessionId,
  isLoading,
  onNewSession,
  onSelectSession,
  onOpenSettings,
}: WorkspaceSidebarProps) {
  const { t } = useTranslation('shell');
  const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const filteredSessions = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return sessions;
    return sessions.filter((session) =>
      `${session.title}\n${session.preview}`.toLocaleLowerCase().includes(normalized),
    );
  }, [query, sessions]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'k'
      )
        return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <aside className="workspace-sidebar" aria-label={t('chat.recentSessions')}>
      <nav aria-label={t('chat.primaryNavigation')} className="sidebar-actions">
        <Button
          className="sidebar-action sidebar-action-primary"
          onClick={onNewSession}
          variant="ghost"
          size="sm"
        >
          <MessageCirclePlus aria-hidden="true" />
          <span>{t('chat.newSession')}</span>
          <kbd className="sidebar-shortcut">Ctrl+N</kbd>
        </Button>

        <div className="sidebar-search">
          <Search aria-hidden="true" className="sidebar-search-icon size-icon-sm" />
          <Input
            ref={searchInputRef}
            aria-keyshortcuts="Control+K Meta+K"
            aria-label={t('chat.searchSessions')}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={t('chat.searchSessions')}
            value={query}
          />
          <kbd className="sidebar-shortcut">Ctrl+K</kbd>
        </div>

        <Button
          aria-disabled="true"
          className="sidebar-action sidebar-action-placeholder"
          disabled
          title={t('chat.comingSoon')}
          variant="ghost"
          size="sm"
        >
          <ClockPlus aria-hidden="true" />
          <span>{t('chat.automation')}</span>
          <span className="sidebar-placeholder-note">{t('chat.notConnected')}</span>
        </Button>
        <Button
          aria-disabled="true"
          className="sidebar-action sidebar-action-placeholder"
          disabled
          title={t('chat.comingSoon')}
          variant="ghost"
          size="sm"
        >
          <TreePalm aria-hidden="true" />
          <span>{t('chat.moments')}</span>
          <span className="sidebar-placeholder-note">{t('chat.notConnected')}</span>
        </Button>
        <Button
          aria-disabled="true"
          className="sidebar-action sidebar-action-placeholder"
          disabled
          title={t('chat.comingSoon')}
          variant="ghost"
          size="sm"
        >
          <Blocks aria-hidden="true" />
          <span>{t('chat.pluginMarket')}</span>
          <span className="sidebar-placeholder-note">{t('chat.notConnected')}</span>
        </Button>
      </nav>

      <div aria-hidden="true" className="sidebar-view-toolbar">
        <div className="sidebar-view-switch">
          <span className="sidebar-view-switch-item">
            <Hash className="size-icon-xs" />
            {t('chat.groupView')}
          </span>
          <span className="sidebar-view-switch-item is-active">
            <Folder className="size-icon-xs" />
            {t('chat.projects')}
          </span>
        </div>
        <div className="sidebar-view-actions">
          <Button
            className="sidebar-toolbar-placeholder"
            disabled
            size="icon-xs"
            title={t('chat.comingSoon')}
            variant="ghost"
          >
            <ListFilter aria-hidden="true" />
          </Button>
          <Button
            className="sidebar-toolbar-placeholder"
            disabled
            size="icon-xs"
            title={t('chat.comingSoon')}
            variant="ghost"
          >
            <Archive aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="sidebar-project-heading">
        <span>
          <ChevronDown aria-hidden="true" className="size-icon-sm" />
          {t('chat.projects')}
        </span>
        <Button
          aria-label={t('chat.addProjectPlaceholder')}
          className="sidebar-toolbar-placeholder"
          disabled
          size="icon-xs"
          title={t('chat.comingSoon')}
          variant="ghost"
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
      <div className="sidebar-project-placeholder" title={t('chat.projectPlaceholder')}>
        <Folder aria-hidden="true" className="size-icon-sm" />
        <span>{t('chat.projectPlaceholder')}</span>
      </div>

      <div className="sidebar-list-heading">
        <span className="sidebar-list-label">
          <MessageSquare aria-hidden="true" className="size-icon-sm" />
          {t('chat.recentSessions')}
        </span>
        <span aria-label={`${sessions.length}`} className="sidebar-session-count">
          {sessions.length}
        </span>
      </div>
      <div className="sidebar-session-list" role="list">
        {isLoading ? (
          <div className="sidebar-empty" role="status">
            {t('chat.sessionLoading')}
          </div>
        ) : filteredSessions.length === 0 ? (
          <div className="sidebar-empty">
            {query ? t('chat.noSearchMatches') : t('chat.noSessions')}
          </div>
        ) : (
          filteredSessions.map((session) => (
            <button
              aria-current={session.sessionId === activeSessionId ? 'page' : undefined}
              className="sidebar-session"
              data-selected={session.sessionId === activeSessionId}
              key={session.sessionId}
              onClick={() => onSelectSession(session.sessionId)}
              role="listitem"
              title={session.title}
              type="button"
            >
              <MessageSquare aria-hidden="true" className="sidebar-session-icon size-icon-sm" />
              <span className="sidebar-session-copy">
                <span className="sidebar-session-title">{session.title}</span>
                <span className="sidebar-session-preview">{session.preview || ' '}</span>
              </span>
            </button>
          ))
        )}
      </div>

      <div className="sidebar-footer">
        <Button
          aria-label={t('settings.open')}
          className="sidebar-profile"
          onClick={onOpenSettings}
          title={t('settings.open')}
          variant="ghost"
        >
          <span aria-hidden="true" className="sidebar-avatar">
            <UserRound className="size-icon-md" strokeWidth={1.7} />
          </span>
          <span className="sidebar-profile-name">{t('settings.profileName')}</span>
        </Button>
        <Button
          aria-label={t('settings.open')}
          className="sidebar-settings"
          onClick={onOpenSettings}
          size="icon-sm"
          title={t('settings.open')}
          variant="ghost"
        >
          <Settings aria-hidden="true" className="size-icon-md" strokeWidth={1.8} />
        </Button>
      </div>
    </aside>
  );
}
