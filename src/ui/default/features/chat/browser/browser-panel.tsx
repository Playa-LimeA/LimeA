import { useEffect, useRef, useState } from 'react';
import { Globe2, Plus, X, ArrowRight, Hand } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  BrowserApi,
  BrowserPage,
  BrowserPageState,
  BrowserUiRequest,
} from '../../../../../shared/contracts/browser';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import './browser-panel.css';

export function BrowserPanel({
  services,
  sessionId,
  active,
}: {
  services: BrowserApi;
  sessionId: string | null;
  active: boolean;
}) {
  const { t } = useTranslation('shell');
  const [pages, setPages] = useState<BrowserPage[]>([]);
  const [states, setStates] = useState<BrowserPageState[]>([]);
  const [selected, setSelected] = useState<string>();
  const [url, setUrl] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [mountError, setMountError] = useState('');
  const address = useRef<{ pageId?: string | undefined; dirty: boolean }>({ dirty: false });
  const surface = useRef<HTMLDivElement>(null);
  const mount = useRef({ id: crypto.randomUUID(), sequence: 0 });
  const identity = useRef(sessionId);
  identity.current = sessionId;
  const current = pages.find((p) => p.pageId === selected && p.sessionId === sessionId);
  const currentState = states.find((state) => state.pageId === current?.pageId);
  const controlledPage = pages.find(
    (page) =>
      page.sessionId === sessionId &&
      states.some((state) => state.pageId === page.pageId && state.controlled),
  );
  const mountedPageId = current?.pageId;
  const mountedStatus = current?.status;
  useEffect(() => {
    setPending(false);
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
      try {
        const value = await services.browserRequest({ action: 'list', sessionId });
        if (live) {
          setPollError('');
          const next = value.pages ?? [];
          setPages(next);
          setStates(value.states ?? []);
          setSelected((old) => (next.some((p) => p.pageId === old) ? old : next[0]?.pageId));
        }
      } catch {
        if (live) setPollError(t('browser.failed'));
      }
      if (live) timer = setTimeout(() => void poll(), 1500);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [services, sessionId, active, t]);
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
      live = false;
      cancelAnimationFrame(frame);
      clearTimeout(retry);
      resize.disconnect();
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      send(null);
    };
  }, [active, mountedPageId, mountedStatus, services, sessionId, t]);
  async function action(input: BrowserUiRequest) {
    const owner = sessionId;
    setPending(true);
    setError('');
    try {
      const value = await services.browserRequest(input);
      if (identity.current === owner && value.pages) {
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
      if (identity.current === owner) setError(t('browser.failed'));
    } finally {
      if (identity.current === owner) setPending(false);
    }
  }
  return (
    <section className="browser-panel" aria-label={t('browser.title')}>
      <div className="browser-tabs">
        {pages
          .filter((p) => p.sessionId === sessionId)
          .map((page) => (
            <div key={page.pageId} className="browser-tab" data-selected={page.pageId === selected}>
              <Button variant="ghost" onClick={() => setSelected(page.pageId)} title={page.url}>
                {page.title || t('browser.blank')}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                disabled={pending}
                aria-label={t('browser.close')}
                onClick={() =>
                  void action({ action: 'close', sessionId: page.sessionId, pageId: page.pageId })
                }
              >
                <X />
              </Button>
            </div>
          ))}
        <Button
          variant="ghost"
          size="icon"
          disabled={pending || !sessionId}
          aria-label={t('browser.newTab')}
          onClick={() => sessionId && void action({ action: 'create', sessionId })}
        >
          <Plus />
        </Button>
      </div>
      <form
        className="browser-address"
        onSubmit={(event) => {
          event.preventDefault();
          if (sessionId && current && url.trim())
            void action({
              action: 'navigate',
              sessionId,
              pageId: current.pageId,
              url:
                /^https?:\/\//i.test(url.trim()) || url === 'about:blank'
                  ? url.trim()
                  : `https://${url.trim()}`,
            });
        }}
      >
        <Input
          aria-label={t('browser.address')}
          value={url}
          onChange={(e) => {
            address.current.dirty = true;
            setUrl(e.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              address.current.dirty = false;
              setUrl(current?.url ?? '');
            }
          }}
          disabled={!current || pending}
          placeholder="https://"
        />
        <Button
          variant="ghost"
          size="icon"
          type="submit"
          disabled={!current || pending}
          aria-label={t('browser.go')}
        >
          <ArrowRight />
        </Button>
        <Button
          variant="outline"
          type="button"
          disabled={!current || pending}
          onClick={() => sessionId && void action({ action: 'takeover', sessionId })}
        >
          <Hand />
          {t('browser.takeover')}
        </Button>
      </form>
      {(error || pollError || mountError) && (
        <p className="browser-notice" role="alert">
          {error || pollError || mountError}
        </p>
      )}
      <div className="browser-surface" ref={surface}>
        {(!current || current.status !== 'live') && (
          <div className="browser-empty">
            <Globe2 />
            <p>{current ? t('browser.suspended') : t('browser.empty')}</p>
          </div>
        )}
      </div>
      <p className="browser-notice">{t('browser.background')}</p>
      <p className="browser-notice" role="status">
        {currentState?.loading && <span>{t('browser.loading')} </span>}
        {controlledPage
          ? t('browser.controlledPage', { title: controlledPage.title || controlledPage.url })
          : t('browser.manualReady')}
      </p>
    </section>
  );
}
