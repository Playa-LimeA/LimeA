import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, CornerDownLeft, History, MessageCircle, Search, X } from 'lucide-react';
import type { ChatSession } from '../../../../shared/contracts/chat';
import type { CharacterAvatar as Avatar } from '../../../../shared/contracts/characters';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import './session-search-dialog.css';

interface SessionSearchProps {
  sessions: ChatSession[];
  archiveMode: boolean;
  characterName: string | null;
  isLoading: boolean;
  sessionAvatar: (session: ChatSession) => Avatar | null;
  onSelectSession: (sessionId: string) => void;
}

export function SessionSearchDialog({ onSelectSession, ...props }: SessionSearchProps) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'k'
      )
        return;
      if (!open && document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      if (open) {
        input.current?.focus();
        input.current?.select();
      } else {
        // 快捷键也能从折叠的侧栏外打开，关闭时应回到原先的输入位置。
        previousFocus.current =
          document.activeElement instanceof HTMLElement && document.activeElement !== document.body
            ? document.activeElement
            : null;
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          className="sidebar-action sidebar-search"
          variant="ghost"
          size="sm"
          aria-keyshortcuts="Control+K Meta+K"
          aria-label={t('chat.searchSessions')}
        >
          <ScrapbookIcon name="search-chat" fallback={Search} />
          <span>{t('chat.searchSessions')}</span>
          <kbd aria-hidden="true" className="sidebar-shortcut">
            Ctrl+K
          </kbd>
        </Button>
      </DialogTrigger>
      <DialogContent
        className="session-search-dialog"
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const target = previousFocus.current;
          previousFocus.current = null;
          if (target?.isConnected && !target.closest('[inert], [hidden]')) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          }
        }}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        <SessionSearchContent
          {...props}
          input={input}
          onSelectSession={(id) => {
            setOpen(false);
            onSelectSession(id);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function highlight(text: string, keyword: string) {
  if (!keyword) return text;
  const match = text.toLocaleLowerCase().indexOf(keyword);
  if (match < 0) return text;
  // 长摘要从命中位置附近开始展示，避免关键词被行尾省略号遮住。
  const start = match > 20 ? match - 12 : 0;
  const end = match + keyword.length;
  return (
    <>
      {start > 0 && '…'}
      {text.slice(start, match)}
      <mark>{text.slice(match, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function SessionSearchContent({
  sessions,
  archiveMode,
  characterName,
  isLoading,
  sessionAvatar,
  onSelectSession,
  input,
}: SessionSearchProps & { input: RefObject<HTMLInputElement | null> }) {
  const { t, i18n } = useTranslation('shell');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const keyword = query.trim().toLocaleLowerCase();
  const formatTime = useMemo(() => {
    const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
    const time = new Intl.DateTimeFormat(i18n.language, { timeStyle: 'short' });
    const today = new Date().toDateString();
    return (timestamp: number) =>
      new Date(timestamp).toDateString() === today
        ? time.format(timestamp)
        : date.format(timestamp);
  }, [i18n.language]);
  const results = useMemo(
    () =>
      sessions
        .filter(
          (session) =>
            !keyword ||
            session.title.toLocaleLowerCase().includes(keyword) ||
            session.preview.toLocaleLowerCase().includes(keyword),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions, keyword],
  );
  const index = Math.max(
    0,
    results.findIndex((session) => session.sessionId === selectedId),
  );
  const selected = results[index];
  const scope = archiveMode
    ? t('chat.archivedSessions')
    : keyword
      ? t('chat.sessionSearchResults')
      : t('chat.recentSessions');
  const updateQuery = (value: string) => {
    setQuery(value);
    setSelectedId(null);
    list.current?.scrollTo(0, 0);
  };

  return (
    <>
      <header className="session-search-header">
        <div className="flex items-center gap-2">
          <ScrapbookIcon
            name={archiveMode ? 'archive-chat' : 'chat-history'}
            fallback={archiveMode ? Archive : History}
            className="size-icon-lg"
          />
          <DialogTitle>{t('chat.searchSessions')}</DialogTitle>
          <DialogClose
            className="session-search-icon-button ml-auto"
            aria-label={t('chat.sessionSearchClose')}
          >
            <X className="size-icon-md" />
          </DialogClose>
        </div>
        <div className="session-search-field">
          <ScrapbookIcon name="search-chat" fallback={Search} className="size-icon-lg" />
          <input
            ref={input}
            value={query}
            type="text"
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={selected ? `${listId}-${index}` : undefined}
            aria-label={t('chat.searchSessions')}
            placeholder={t('chat.sessionSearchPlaceholder')}
            onChange={(event) => updateQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229 || !selected) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                onSelectSession(selected.sessionId);
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const next =
                  (index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
                setSelectedId(results[next]!.sessionId);
                list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
              }
            }}
          />
          {query && (
            <button
              className="session-search-icon-button"
              type="button"
              aria-label={t('chat.sessionSearchClear')}
              onClick={() => {
                updateQuery('');
                input.current?.focus();
              }}
            >
              <X className="size-icon-sm" />
            </button>
          )}
        </div>
      </header>
      <div className="session-search-scope" role="status">
        <span className="truncate">
          {scope}
          {characterName && ` · ${characterName}`}
        </span>
        {!isLoading && <span className="tabular-nums">{results.length}</span>}
      </div>
      <div className="session-search-body">
        <div
          id={listId}
          className="session-search-list"
          role="listbox"
          ref={list}
          aria-label={scope}
          aria-busy={isLoading}
        >
          {results.map((session, i) => (
            <div
              role="option"
              aria-selected={i === index}
              key={session.sessionId}
              id={`${listId}-${i}`}
              className="session-search-row"
              onMouseDown={(event) => event.preventDefault()}
              onPointerMove={() => setSelectedId(session.sessionId)}
              onClick={() => onSelectSession(session.sessionId)}
            >
              <CharacterAvatar
                className="session-search-avatar"
                src={
                  session.characterId === BLANK_CHARACTER_ID
                    ? null
                    : characterAvatarUrl({ mode: 'custom', avatar: sessionAvatar(session) })
                }
                fallback={
                  <ScrapbookIcon
                    name="chat-history"
                    fallback={MessageCircle}
                    className="size-icon-lg"
                  />
                }
              />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate font-medium" title={session.title}>
                  {highlight(session.title, keyword)}
                </span>
                {session.preview && session.preview !== session.title && (
                  <span className="truncate text-muted-foreground text-sm">
                    {highlight(session.preview, keyword)}
                  </span>
                )}
              </div>
              <span className="session-search-date">{formatTime(session.updatedAt)}</span>
              <CornerDownLeft aria-hidden="true" className="size-icon-sm" />
            </div>
          ))}
        </div>
        {!selected && (
          <div className="session-search-empty" role="status">
            <ScrapbookIcon name="search-content" fallback={Search} size={34} />
            {isLoading
              ? t('chat.sessionLoading')
              : keyword || characterName
                ? t('chat.noSearchMatches')
                : archiveMode
                  ? t('chat.noArchivedSessions')
                  : t('chat.noSessions')}
          </div>
        )}
      </div>
      <footer className="session-search-hints" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd>
          {t('chat.sessionSearchSelect')}
        </span>
        <span>
          <kbd>↵</kbd>
          {t('chat.sessionSearchOpen')}
        </span>
        <span>
          <kbd>Esc</kbd>
          {t('chat.sessionSearchClose')}
        </span>
      </footer>
    </>
  );
}
