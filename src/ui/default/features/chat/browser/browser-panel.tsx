import { ScrapbookIcon } from '../../../components/scrapbook-icon';
import type { BrowserNavigation } from './browser-status';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { resolveBrowserAddress } from './browser-address';
import { Globe2, Plus, X, ArrowRight, Hand, LoaderCircle, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  BROWSER_ZOOM_PERCENTAGES,
  type BrowserApi,
  type BrowserPage,
  type BrowserPageState,
  type BrowserUiRequest,
} from '../../../../../shared/contracts/browser';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../../components/ui/tabs';
import './browser-panel.css';

export function BrowserPanel({
  services,
  sessionId,
  active,
  navigation,
  onNavigationComplete,
}: {
  services: BrowserApi;
  sessionId: string | null;
  active: boolean;
  navigation?: BrowserNavigation | null;
  onNavigationComplete?: ((requestId: string) => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  const [pages, setPages] = useState<BrowserPage[]>([]);
  const [states, setStates] = useState<BrowserPageState[]>([]);
  const [selected, setSelected] = useState<string>();
  const [url, setUrl] = useState('');
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [mountError, setMountError] = useState('');
  const address = useRef<{ pageId?: string | undefined; dirty: boolean }>({ dirty: false });
  const surface = useRef<HTMLDivElement>(null);
  const mount = useRef({ id: crypto.randomUUID(), sequence: 0 });
  const identity = useRef(sessionId);
  const revision = useRef(0);
  const initialSession = useRef<string | null>(null);
  const openHome = useEffectEvent((owner: string) => {
    void action({ action: 'create', sessionId: owner, home: 'if-empty' });
  });
  const displayRevision = useRef<{ sessionId: string; revision: number } | undefined>(undefined);
  identity.current = sessionId;
  const current = pages.find((p) => p.pageId === selected && p.sessionId === sessionId);
  const currentState = states.find((state) => state.pageId === current?.pageId);
  const loading = currentState?.loading || pending.has(`navigate:${current?.pageId}`);
  const zoomPercent = currentState?.zoomPercent ?? 100;
  const mountedPageId = current?.pageId;
  const mountedStatus = current?.status;
  const webview = document.documentElement.hasAttribute('data-limea-browser-webview');
  const anchorPageId = webview && active && mountedStatus === 'live' ? mountedPageId : undefined;
  useEffect(() => {
    setPending(new Set());
    revision.current++;
    setError('');
    setPollError('');
    setMountError('');
    setStates([]);
  }, [sessionId]);
  useEffect(() => {
    if (address.current.pageId !== current?.pageId) {
      address.current = { pageId: current?.pageId, dirty: false };
    }
    if (!address.current.dirty) setUrl(current?.url ?? '');
  }, [current?.url, current?.pageId]);
  useEffect(() => {
    if (!sessionId || !active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const version = revision.current;
      try {
        const value = await services.browserRequest({ action: 'list', sessionId });
        if (live && version === revision.current) {
          setPollError('');
          const next = value.pages ?? [];
          setPages(next);
          setStates(value.states ?? []);
          const hint = value.display;
          const follow =
            hint &&
            next.some((p) => p.pageId === hint.pageId) &&
            (displayRevision.current?.sessionId !== sessionId ||
              displayRevision.current.revision !== hint.revision);
          if (follow) displayRevision.current = { sessionId, revision: hint.revision };
          const target = navigation?.sessionId === sessionId ? navigation : null;
          // 只消费第一次有效的清单。关闭最后一页、切换面板和轮询都不自动重开。
          if (initialSession.current !== sessionId) {
            initialSession.current = sessionId;
            if (!target && next.length === 0) openHome(sessionId);
          }
          if (target) {
            if (!next.some((p) => p.pageId === target.pageId))
              setError(t('browser.pageUnavailable'));
            onNavigationComplete?.(target.requestId);
          }
          setSelected((old) =>
            target && next.some((p) => p.pageId === target.pageId)
              ? target.pageId
              : follow
                ? hint.pageId
                : next.some((p) => p.pageId === old)
                  ? old
                  : next[0]?.pageId,
          );
        }
      } catch {
        if (live) setPollError(t('browser.failed'));
      }
      if (live) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [services, sessionId, active, t, refresh, navigation, onNavigationComplete]);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    let frame = 0;
    let lastMount = '';
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let latestSequence = 0;
    const popupSelector = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';
    const send = (
      pageId: string | null,
      bounds?: { x: number; y: number; width: number; height: number },
    ) => {
      const nextMount = JSON.stringify([pageId, bounds]);
      if (nextMount === lastMount) return;
      lastMount = nextMount;
      const sequence = ++mount.current.sequence;
      latestSequence = sequence;
      void services
        .browserMount({
          mountId: mount.current.id,
          sequence,
          sessionId,
          pageId,
          ...(bounds ? { bounds } : {}),
        })
        .then(() => {
          if (live && sequence === latestSequence) {
            failures = 0;
            setMountError('');
          }
        })
        .catch(() => {
          if (!live || sequence !== latestSequence) return;
          lastMount = '';
          setMountError(t('browser.failed'));
          // Failed requests must not poison de-duplication. Bound retries to avoid a busy loop.
          if (++failures <= 3) retry = setTimeout(schedule, 250 * failures);
        });
    };
    const update = () => {
      if (!live) return;
      if (webview) {
        send(anchorPageId ?? null);
        return;
      }
      const rect = surface.current?.getBoundingClientRect();
      const popup = [...document.querySelectorAll(popupSelector)].some(
        (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden',
      );
      if (
        !active ||
        popup ||
        !mountedPageId ||
        mountedStatus !== 'live' ||
        !rect ||
        rect.width < 1 ||
        rect.height < 1
      ) {
        send(null);
        return;
      }
      send(mountedPageId, {
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const cleanup = () => {
      live = false;
      cancelAnimationFrame(frame);
      clearTimeout(retry);
      send(null);
    };
    if (webview) {
      update();
      return cleanup;
    }
    const resize = new ResizeObserver(schedule);
    if (surface.current) resize.observe(surface.current);
    const affectsPopup = (node: Node) =>
      node instanceof Element &&
      (node.matches(popupSelector) || Boolean(node.querySelector(popupSelector)));
    const observer = new MutationObserver((records) => {
      if (
        records.some((record) =>
          record.type === 'attributes'
            ? affectsPopup(record.target)
            : [...record.addedNodes, ...record.removedNodes].some(affectsPopup),
        )
      )
        schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'hidden', 'aria-hidden'],
    });
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    update();
    return () => {
      resize.disconnect();
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      cleanup();
    };
  }, [active, anchorPageId, mountedPageId, mountedStatus, services, sessionId, t, webview]);
  async function action(input: BrowserUiRequest) {
    const owner = sessionId;
    const key = `${input.action}:${'pageId' in input ? input.pageId : ''}`;
    if (pending.has(key)) return;
    const version = ++revision.current;
    setPending((old) => new Set(old).add(key));
    setError('');
    try {
      const value = await services.browserRequest(input);
      if (identity.current !== owner || version !== revision.current) return;
      if (value.states) setStates(value.states);
      if (value.pages) {
        if (input.action === 'navigate' && address.current.pageId === input.pageId) {
          address.current.dirty = false;
          setUrl(value.pages.find((page) => page.pageId === input.pageId)?.url ?? url);
        }
        setPages(value.pages);
        if (input.action === 'create') setSelected(value.pages.at(-1)?.pageId);
        else
          setSelected((old) =>
            value.pages!.some((p) => p.pageId === old) ? old : value.pages![0]?.pageId,
          );
      }
    } catch {
      if (identity.current === owner && version === revision.current) setError(t('browser.failed'));
    } finally {
      if (identity.current === owner) {
        if (version === revision.current) revision.current++;
        setPending((old) => {
          const next = new Set(old);
          next.delete(key);
          return next;
        });
        setRefresh((old) => old + 1);
      }
    }
  }
  return (
    <Tabs
      className="browser-panel gap-0"
      value={current?.pageId ?? ''}
      onValueChange={setSelected}
      asChild
    >
      <section aria-label={t('browser.title')}>
        <div className="browser-tabs">
          <div className="browser-tabs-scroll">
            {pages.some((page) => page.sessionId === sessionId) && (
              <TabsList className="w-max" aria-label={t('browser.tabsLabel')}>
                {pages
                  .filter((p) => p.sessionId === sessionId)
                  .map((page) => (
                    <div
                      key={page.pageId}
                      className="browser-tab relative flex shrink-0 items-center"
                    >
                      <TabsTrigger
                        value={page.pageId}
                        className="h-control-sm max-w-48 flex-none pr-8"
                        title={page.url}
                      >
                        {(states.some((state) => state.pageId === page.pageId && state.loading) ||
                          pending.has(`navigate:${page.pageId}`)) && (
                          <LoaderCircle
                            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                            aria-label={t('browser.loading')}
                          />
                        )}
                        <span className="truncate">{page.title || t('browser.blank')}</span>
                      </TabsTrigger>
                      <Button
                        className="absolute right-0.5 top-1/2 -translate-y-1/2"
                        variant="ghost"
                        size="icon-xs"
                        disabled={pending.has(`close:${page.pageId}`)}
                        aria-label={t('browser.close')}
                        onClick={() =>
                          void action({
                            action: 'close',
                            sessionId: page.sessionId,
                            pageId: page.pageId,
                          })
                        }
                      >
                        <X />
                      </Button>
                    </div>
                  ))}
              </TabsList>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={pending.has('create:') || !sessionId}
            aria-label={t('browser.newTab')}
            onClick={() => {
              if (!sessionId) return;
              initialSession.current = sessionId;
              void action({ action: 'create', sessionId, home: 'new-tab' });
            }}
          >
            <Plus />
          </Button>
        </div>
        <TabsContent value={current?.pageId ?? ''} className="browser-content" forceMount>
          <form
            className="browser-address"
            onSubmit={(event) => {
              event.preventDefault();
              if (!sessionId || !current || !url.trim() || currentState?.controlled) return;
              const destination = resolveBrowserAddress(url);
              if (!destination) {
                setError(t('browser.invalidAddress'));
                return;
              }
              void action({
                action: 'navigate',
                sessionId,
                pageId: current.pageId,
                url: destination,
              });
            }}
          >
            <Input
              aria-label={t('browser.address')}
              value={url}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(e) => {
                setError('');
                address.current.dirty = true;
                setUrl(e.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setError('');
                  address.current.dirty = false;
                  setUrl(current?.url ?? '');
                }
              }}
              disabled={!current}
              readOnly={currentState?.controlled}
              title={currentState?.controlled ? t('browser.takeoverFirst') : undefined}
              placeholder={t('browser.addressPlaceholder')}
            />
            {loading ? (
              <Button
                variant="ghost"
                size="icon"
                type="button"
                disabled={pending.has(`stop:${current?.pageId}`)}
                aria-label={t('browser.stop')}
                onClick={() =>
                  sessionId &&
                  current &&
                  void action({ action: 'stop', sessionId, pageId: current.pageId })
                }
              >
                <ScrapbookIcon name="stop-reply" fallback={Square} />
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                type="submit"
                disabled={!current || currentState?.controlled}
                aria-label={t('browser.go')}
              >
                <ArrowRight />
              </Button>
            )}
            <select
              className="ui-select-trigger browser-zoom"
              aria-label={t('browser.zoom')}
              title={t('browser.zoom')}
              value={zoomPercent}
              disabled={
                !sessionId ||
                current?.status !== 'live' ||
                !currentState ||
                currentState.controlled ||
                pending.has(`zoom:${current.pageId}`)
              }
              onChange={(event) => {
                const percent = BROWSER_ZOOM_PERCENTAGES.find(
                  (level) => level === Number(event.target.value),
                );
                if (sessionId && current && percent !== undefined)
                  void action({
                    action: 'zoom',
                    sessionId,
                    pageId: current.pageId,
                    zoomPercent: percent,
                  });
              }}
            >
              {!BROWSER_ZOOM_PERCENTAGES.some((level) => level === zoomPercent) && (
                <option value={zoomPercent} hidden>
                  {zoomPercent}%
                </option>
              )}
              {BROWSER_ZOOM_PERCENTAGES.map((percent) => (
                <option key={percent} value={percent}>
                  {percent}%
                </option>
              ))}
            </select>
            <Button
              variant="outline"
              type="button"
              disabled={!current || pending.has('takeover:')}
              title={
                currentState?.controlled
                  ? t('browser.controlledPage', { title: current?.title || current?.url || '' })
                  : t('browser.takeover')
              }
              onClick={() => sessionId && void action({ action: 'takeover', sessionId })}
            >
              <ScrapbookIcon name="human-takeover" fallback={Hand} />
              {t('browser.takeover')}
            </Button>
          </form>
          {(error || pollError || mountError || currentState?.error) && (
            <p className="browser-notice" role="alert">
              {error ||
                pollError ||
                mountError ||
                (currentState?.error === 'load-failed'
                  ? t('browser.loadFailed')
                  : currentState?.error === 'popup-blocked'
                    ? t('browser.popupBlocked')
                    : t('browser.popupFailed'))}
            </p>
          )}
          <div className="browser-surface" ref={surface} data-limea-browser-anchor={anchorPageId}>
            {(!current || current.status !== 'live') && (
              <div className="browser-empty">
                <ScrapbookIcon name="browser-control" fallback={Globe2} />
                <p>{current ? t('browser.suspended') : t('browser.empty')}</p>
              </div>
            )}
          </div>
        </TabsContent>
      </section>
    </Tabs>
  );
}
