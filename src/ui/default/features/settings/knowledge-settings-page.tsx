import type { KnowledgeChatRequest } from '../knowledge/knowledge-chat';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BookOpenText,
  ChevronRight,
  FileText,
  LibraryBig,
  ListTodo,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import type { KnowledgeBase } from '../../../../shared/contracts/knowledge';
import type { KnowledgeApi, KnowledgeReply } from '../../../../shared/contracts/knowledge-api';
import { Button } from '../../components/ui/button';
import { KnowledgeBaseConfiguration } from '../knowledge/knowledge-base-configuration';
import {
  KnowledgeLibraryPage,
  emptyLibraryState,
  type KnowledgeLibraryState,
} from '../knowledge/knowledge-library-page';
import { KnowledgeLoading } from '../knowledge/knowledge-loading';
import '../knowledge/knowledge.css';

const guideIcons = {
  sources: { name: 'read-file', fallback: FileText },
  pages: { name: 'knowledge', fallback: BookOpenText },
  tasks: { name: 'todo', fallback: ListTodo },
} as const;

export function KnowledgeSettingsPage({
  services,
  active,
  onChat,
}: {
  services: KnowledgeApi & Pick<import('../../../../shared/contracts/chat').ChatApi, 'onChatEvent'>;
  active: boolean;
  onChat(request: KnowledgeChatRequest): void;
}) {
  const { t } = useTranslation('shell');
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [baseCursor, setBaseCursor] = useState<string | null>(null);
  const [morePending, setMorePending] = useState(false);
  const [baseId, setBaseId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revision, setRevision] = useState(0);
  const [libraryStates, setLibraryStates] = useState<Record<string, KnowledgeLibraryState>>({});
  const selectedId = useRef(baseId);
  selectedId.current = baseId;
  const loadedPages = useRef(1);
  const listGeneration = useRef(0);
  const moreBusy = useRef(false);
  const overview = useRef<HTMLElement>(null);
  const overviewScroll = useRef(0);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const cards = useRef(new Map<string, HTMLButtonElement>());
  const returnFocus = useRef<{ baseId?: string | undefined; reveal?: boolean } | null>(null);
  const seenKnowledgeEvents = useRef(new Set<string>());

  useEffect(() => {
    if (!active) return;
    return services.onChatEvent((event) => {
      if (event.type === 'run-finished') {
        setRevision((value) => value + 1);
        return;
      }
      if (event.type !== 'message-stream') return;
      let changed = false;
      for (const part of event.parts) {
        if (part.tool?.status !== 'succeeded' || part.tool.result?.type !== 'knowledge') continue;
        const key = `${part.tool.executionId}:${part.tool.finishedAt}`;
        if (seenKnowledgeEvents.current.has(key)) continue;
        seenKnowledgeEvents.current.add(key);
        changed = true;
      }
      while (seenKnowledgeEvents.current.size > 256)
        seenKnowledgeEvents.current.delete(seenKnowledgeEvents.current.values().next().value!);
      if (changed) setRevision((value) => value + 1);
    });
  }, [services, active]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    const generation = ++listGeneration.current;
    moreBusy.current = false;
    setMorePending(false);
    setLoading(true);
    setError(false);
    void (async () => {
      const items: KnowledgeBase[] = [];
      let cursor: string | null = null;
      // Refresh the loaded range so returning from a library keeps its place in the list.
      for (let index = 0; index < loadedPages.current; index++) {
        const reply = await services.knowledgeRequest({
          action: 'listBases',
          limit: 50,
          ...(cursor ? { cursor } : {}),
        });
        if (!current) return;
        items.push(...(reply.bases?.items ?? []));
        cursor = reply.bases?.nextCursor ?? null;
        if (!cursor) break;
      }
      const selected = selectedId.current;
      if (selected && !items.some((item) => item.baseId === selected)) {
        const reply = await services.knowledgeRequest({ action: 'getBase', baseId: selected });
        if (!current) return;
        if (reply.base) items.push(reply.base);
        else if (selectedId.current === selected) setBaseId(null);
      }
      setBases([...new Map(items.map((item) => [item.baseId, item])).values()]);
      setBaseCursor(cursor);
    })()
      .catch(() => {
        if (current) setError(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
      listGeneration.current = generation + 1;
    };
  }, [services, active, revision]);

  useLayoutEffect(() => {
    if (creating || baseId || !returnFocus.current) return;
    const target = returnFocus.current.baseId
      ? cards.current.get(returnFocus.current.baseId)
      : createTrigger.current;
    if (!target && loading) return;
    if (overview.current) overview.current.scrollTop = overviewScroll.current;
    (target ?? createTrigger.current)?.focus({ preventScroll: true });
    if (returnFocus.current.reveal) target?.scrollIntoView({ block: 'nearest' });
    returnFocus.current = null;
  }, [baseId, creating, loading]);

  async function loadMore() {
    if (!baseCursor || loading || moreBusy.current) return;
    const generation = listGeneration.current;
    moreBusy.current = true;
    setMorePending(true);
    setError(false);
    try {
      const reply = await services.knowledgeRequest({
        action: 'listBases',
        cursor: baseCursor,
        limit: 50,
      });
      if (generation !== listGeneration.current) return;
      setBases((current) => [
        ...new Map(
          [...current, ...(reply.bases?.items ?? [])].map((item) => [item.baseId, item]),
        ).values(),
      ]);
      setBaseCursor(reply.bases?.nextCursor ?? null);
      loadedPages.current++;
    } catch {
      if (generation === listGeneration.current) setError(true);
    } finally {
      if (generation === listGeneration.current) {
        moreBusy.current = false;
        setMorePending(false);
      }
    }
  }

  function updateLibraryState(id: string, patch: Partial<KnowledgeLibraryState>) {
    setLibraryStates((states) => ({
      ...states,
      [id]: { ...(states[id] ?? emptyLibraryState()), ...patch },
    }));
  }
  function applyReply(reply: KnowledgeReply) {
    if (reply.base)
      setBases((current) =>
        current.map((item) => (item.baseId === reply.base!.baseId ? reply.base! : item)),
      );
    // Updates return a generic receipt; reload metadata through the typed list response.
    setRevision((value) => value + 1);
  }

  if (creating)
    return (
      <KnowledgeBaseConfiguration
        services={services}
        onBack={() => {
          returnFocus.current = {};
          setCreating(false);
        }}
        onSaved={(reply) => {
          if (reply.base)
            setBases((current) => [
              reply.base!,
              ...current.filter((item) => item.baseId !== reply.base!.baseId),
            ]);
          returnFocus.current = { baseId: reply.base?.baseId, reveal: true };
          setCreating(false);
          setRevision((value) => value + 1);
        }}
      />
    );

  const base = bases.find((item) => item.baseId === baseId);
  if (base)
    return (
      <KnowledgeLibraryPage
        key={base.baseId}
        base={base}
        services={services}
        active={active}
        refreshRevision={revision}
        refreshing={loading}
        refreshFailed={error}
        onRefresh={() => setRevision((value) => value + 1)}
        ui={libraryStates[base.baseId] ?? emptyLibraryState()}
        onUiChange={(patch) => updateLibraryState(base.baseId, patch)}
        onChange={applyReply}
        onChat={onChat}
        onBack={(scrollTop) => {
          updateLibraryState(base.baseId, { scrollTop });
          returnFocus.current = { baseId: base.baseId };
          setBaseId(null);
        }}
        onDeleted={() => {
          const remaining = bases.filter((item) => item.baseId !== base.baseId);
          setBases(remaining);
          setLibraryStates((states) => {
            const next = { ...states };
            delete next[base.baseId];
            return next;
          });
          returnFocus.current = { baseId: remaining[0]?.baseId, reveal: true };
          setBaseId(null);
          setRevision((value) => value + 1);
        }}
      />
    );

  return (
    <section ref={overview} className="settings-page knowledge-settings-page knowledge-overview">
      <div className="settings-page-content">
        <header className="settings-page-header knowledge-page-header">
          <div>
            <h1>
              <ScrapbookIcon name="knowledge" fallback={LibraryBig} />
              {t('settings.knowledgeBase')}
            </h1>
            <p>{t('knowledge.description')}</p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('knowledge.refresh')}
            title={t('knowledge.refresh')}
            disabled={loading || morePending}
            onClick={() => setRevision((value) => value + 1)}
          >
            <ScrapbookIcon name="retry-reply" fallback={RefreshCw} className="size-icon-sm" />
          </Button>
        </header>
        <div className="knowledge-welcome">
          <div className="knowledge-welcome-main">
            <div className="knowledge-welcome-icon" aria-hidden="true">
              <ScrapbookIcon name="knowledge" fallback={BookOpenText} strokeWidth={1.4} />
            </div>
            <h2>{t('knowledge.welcomeTitle')}</h2>
            <p>{t('knowledge.welcomeDescription')}</p>
            <Button
              ref={createTrigger}
              size="lg"
              onClick={() => {
                overviewScroll.current = overview.current?.scrollTop ?? 0;
                setCreating(true);
              }}
            >
              <Plus aria-hidden="true" className="size-icon-md" />
              {t(bases.length ? 'knowledge.create' : 'knowledge.createFirst')}
            </Button>
            <span className="knowledge-welcome-note">{t('knowledge.welcomeHint')}</span>
          </div>
          <div className="knowledge-guide">
            {(['sources', 'pages', 'tasks'] as const).map((value) => (
              <div className="knowledge-guide-item" key={value}>
                <ScrapbookIcon {...guideIcons[value]} aria-hidden="true" className="size-icon-lg" />
                <div>
                  <h3>{t(`knowledge.guide.${value}.title`)}</h3>
                  <p>{t(`knowledge.guide.${value}.description`)}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
        {error && (
          <p role="alert" className="knowledge-error">
            {t('knowledge.failed')}
          </p>
        )}
        {(bases.length > 0 || loading) && (
          <section
            className="knowledge-library-list"
            aria-label={t('knowledge.libraryList')}
            aria-busy={loading}
          >
            <h2>{t('knowledge.libraryList')}</h2>
            {bases.length === 0 && loading ? (
              <KnowledgeLoading />
            ) : (
              bases.map((item) => (
                <button
                  key={item.baseId}
                  type="button"
                  ref={(element) => {
                    if (element) cards.current.set(item.baseId, element);
                    else cards.current.delete(item.baseId);
                  }}
                  className="knowledge-library-card"
                  aria-label={t('knowledge.openLibrary', { name: item.name })}
                  onClick={() => {
                    overviewScroll.current = overview.current?.scrollTop ?? 0;
                    setBaseId(item.baseId);
                  }}
                >
                  <span className="knowledge-library-icon">
                    <ScrapbookIcon name="knowledge" fallback={LibraryBig} aria-hidden="true" />
                  </span>
                  <span className="knowledge-library-copy">
                    <strong>{item.name}</strong>
                    <span>{item.purpose || t('knowledge.noPurpose')}</span>
                  </span>
                  <span className="knowledge-base-status" data-status={item.status}>
                    {t(
                      item.status === 'active'
                        ? 'knowledge.enabled'
                        : item.status === 'disabled'
                          ? 'knowledge.disabled'
                          : 'knowledge.deleting',
                    )}
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="size-icon-md knowledge-library-arrow"
                  />
                </button>
              ))
            )}
            {baseCursor && (
              <Button
                variant="outline"
                disabled={loading || morePending}
                onClick={() => void loadMore()}
              >
                {t(morePending ? 'knowledge.loading' : 'knowledge.moreBases')}
              </Button>
            )}
          </section>
        )}
      </div>
    </section>
  );
}
