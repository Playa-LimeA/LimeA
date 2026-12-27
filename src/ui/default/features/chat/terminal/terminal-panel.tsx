import { ScrapbookIcon } from '../../../components/scrapbook-icon';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, X, SquareTerminal } from 'lucide-react';
import type { TerminalApi, UserTerminal } from '../../../../../shared/contracts/terminal';
import { Button } from '../../../components/ui/button';
import './terminal-panel.css';
const TerminalScreen = lazy(() =>
  import('./terminal-screen').then((module) => ({ default: module.TerminalScreen })),
);
export function TerminalPanel({
  services,
  sessionId,
  active,
  hasWorkspace,
  navigation,
  onNavigationComplete,
}: {
  navigation?: { sessionId: string; terminalId: string; requestId: string } | null | undefined;
  onNavigationComplete?: ((requestId: string) => void) | undefined;
  services: TerminalApi;
  sessionId: string | null;
  active: boolean;
  hasWorkspace: boolean;
}) {
  const { t } = useTranslation('shell');
  const [entry, setEntry] = useState<{ sessionId: string; items: UserTerminal[] } | null>(null);
  const [shells, setShells] = useState<{ id: string; name: string }[]>([]);
  const [shellId, setShellId] = useState(
    () => localStorage.getItem('limea.user-terminal.shell') ?? '',
  );
  const [selected, setSelected] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const identity = useRef(sessionId);
  identity.current = sessionId;
  const lock = useRef(false);
  const items = entry?.sessionId === sessionId ? entry.items : [];
  const current = items.find((item) => item.terminalId === selected) ?? items.at(-1);
  useEffect(() => {
    if (!active || !navigation || navigation.sessionId !== sessionId) return;
    setSelected(navigation.terminalId);
    onNavigationComplete?.(navigation.requestId);
  }, [active, navigation, sessionId, onNavigationComplete]);
  const reportError = useCallback(() => setError(true), []);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void services
      .terminalRequest({ action: 'shells' })
      .then((value) => {
        if (!live) return;
        setShells(value.shells ?? []);
        setShellId((old) =>
          value.shells?.some((shell) => shell.id === old) ? old : (value.shells?.[0]?.id ?? ''),
        );
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, [active, services, revision]);
  useEffect(() => {
    if (!active || !sessionId || !hasWorkspace) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await services.terminalRequest({ action: 'list', sessionId });
        if (live) setEntry({ sessionId, items: value.terminals ?? [] });
      } catch {
        if (live) setError(true);
      }
      if (live) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, sessionId, services, hasWorkspace, revision]);
  async function action(terminalId?: string) {
    if (!sessionId || lock.current) return;
    const owner = sessionId;
    lock.current = true;
    setPending(true);
    setError(false);
    try {
      const value = await services.terminalRequest(
        terminalId
          ? { action: 'close', sessionId, terminalId }
          : { action: 'create', sessionId, terminalId: crypto.randomUUID(), shellId },
      );
      if (identity.current !== owner) return;
      if (value.terminal) {
        setSelected(value.terminal.terminalId);
        localStorage.setItem('limea.user-terminal.shell', shellId);
      }
      const list = await services.terminalRequest({ action: 'list', sessionId });
      if (identity.current === owner) setEntry({ sessionId, items: list.terminals ?? [] });
    } catch {
      if (identity.current === owner) setError(true);
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  return (
    <section className="user-terminal-panel" aria-label={t('terminal.title')}>
      <div className="user-terminal-toolbar">
        <select
          aria-label={t('terminal.shell')}
          value={shellId}
          disabled={pending || !shells.length}
          onChange={(event) => setShellId(event.target.value)}
        >
          {!shells.length && <option value="">{t('terminal.shell')}</option>}
          {shells.map((shell) => (
            <option key={shell.id} value={shell.id}>
              {shell.name}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending || !sessionId || !hasWorkspace || !shellId || items.length >= 8}
          onClick={() => void action()}
        >
          <Plus className="size-icon-sm" />
          {t('terminal.new')}
        </Button>
      </div>
      {items.length > 0 && (
        <div className="user-terminal-tabs" role="tablist" aria-label={t('terminal.tabs')}>
          {items.map((item) => (
            <div className="user-terminal-tab" key={item.terminalId}>
              <button
                type="button"
                role="tab"
                aria-selected={current?.terminalId === item.terminalId}
                onClick={() => setSelected(item.terminalId)}
                title={item.cwd}
              >
                <ScrapbookIcon name="terminal" fallback={SquareTerminal} className="size-icon-sm" />
                {item.title}
              </button>
              <button
                type="button"
                aria-label={t('terminal.close')}
                disabled={pending}
                onClick={() => void action(item.terminalId)}
              >
                <X className="size-icon-xs" />
              </button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <div role="alert" className="user-terminal-notice">
          {t('terminal.failed')}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setError(false);
              setRevision((v) => v + 1);
            }}
          >
            {t('terminal.retry')}
          </Button>
        </div>
      )}
      {!current ? (
        <div className="user-terminal-empty">
          <ScrapbookIcon name="terminal" fallback={SquareTerminal} />
          <p>
            {t(
              !sessionId
                ? 'terminal.sessionRequired'
                : !hasWorkspace
                  ? 'terminal.workspaceRequired'
                  : 'terminal.empty',
            )}
          </p>
          <p>{t('terminal.permission')}</p>
        </div>
      ) : (
        <>
          <div className="user-terminal-info" title={current.cwd}>
            {current.cwd} · {t(`terminal.status.${current.status}`)}
            {current.exitCode !== null ? ` (${current.exitCode})` : ''}
          </div>
          {current.status === 'interrupted' && (
            <p className="user-terminal-notice">{t('terminal.interrupted')}</p>
          )}
          <Suspense fallback={<p>{t('terminal.loading')}</p>}>
            <TerminalScreen
              key={`${sessionId}:${current.terminalId}:${revision}`}
              services={services}
              terminal={current}
              active={active}
              label={t('terminal.input')}
              onError={reportError}
            />
          </Suspense>
        </>
      )}
    </section>
  );
}
