import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpenText, FolderOpen, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MessageInputContext } from '../../../../shared/contracts/message-input-context';
import type { KnowledgeApi } from '../../../../shared/contracts/knowledge-api';
import type { KnowledgeBase } from '../../../../shared/contracts/knowledge';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import './knowledge-input-context.css';

export function KnowledgeInputContext({
  context,
  controls,
}: {
  context: MessageInputContext;
  controls?: {
    services: KnowledgeApi;
    disabled: boolean;
    onChange(context: MessageInputContext): void;
    onRemove(): void;
  };
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const epoch = useRef(0);
  const moreBusy = useRef(false);
  const changeButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const services = controls?.services;
  useEffect(() => {
    if (open) (choosing ? backButton : changeButton).current?.focus();
  }, [open, choosing]);
  useEffect(() => {
    if (!open || !choosing || !services) return;
    let current = true;
    const generation = ++epoch.current;
    moreBusy.current = false;
    setLoading(true);
    setFailed(false);
    setBases([]);
    setCursor(null);
    void services
      .knowledgeRequest({ action: 'listBases', limit: 50 })
      .then((reply) => {
        if (!current) return;
        setBases(reply.bases?.items.filter((base) => base.status === 'active') ?? []);
        setCursor(reply.bases?.nextCursor ?? null);
      })
      .catch(() => {
        if (current) setFailed(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
      epoch.current = generation + 1;
    };
  }, [open, choosing, services, refresh]);
  async function more() {
    if (!services || !cursor || loading || moreBusy.current) return;
    const generation = epoch.current;
    moreBusy.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const reply = await services.knowledgeRequest({ action: 'listBases', limit: 50, cursor });
      if (generation !== epoch.current) return;
      setBases((current) => [
        ...new Map(
          [
            ...current,
            ...(reply.bases?.items.filter((base) => base.status === 'active') ?? []),
          ].map((base) => [base.baseId, base]),
        ).values(),
      ]);
      setCursor(reply.bases?.nextCursor ?? null);
    } catch {
      if (generation === epoch.current) setFailed(true);
    } finally {
      if (generation === epoch.current) {
        moreBusy.current = false;
        setLoading(false);
      }
    }
  }
  const detail =
    context.action === 'import'
      ? context.path
      : context.action === 'continue'
        ? context.goal
        : null;
  const title = t(`knowledge.taskContext.title.${context.action}`);
  const description = t('knowledge.taskContext.details', { task: title, name: context.baseName });
  return (
    <span className="knowledge-input-context">
      <Popover
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          setChoosing(false);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="knowledge-input-label"
            disabled={controls?.disabled}
            aria-label={description}
            title={context.baseName}
          >
            <BookOpenText aria-hidden="true" className="size-icon-sm knowledge-input-icon" />
            <span>{title}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="knowledge-input-popover" aria-label={description}>
          {choosing && controls && context.action !== 'continue' ? (
            <div className="knowledge-input-picker">
              <div className="knowledge-input-picker-heading">
                <Button
                  ref={backButton}
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('knowledge.taskContext.back')}
                  onClick={() => setChoosing(false)}
                >
                  <ArrowLeft aria-hidden="true" className="size-icon-sm" />
                </Button>
                <strong>{t('knowledge.selectBase')}</strong>
              </div>
              <div className="knowledge-input-options">
                {bases.map((base) => (
                  <Button
                    type="button"
                    variant="ghost"
                    key={base.baseId}
                    disabled={controls.disabled}
                    aria-pressed={base.baseId === context.baseId}
                    onClick={() => {
                      controls.onChange({ ...context, baseId: base.baseId, baseName: base.name });
                      setOpen(false);
                    }}
                  >
                    <span>{base.name}</span>
                    {base.purpose && <small>{base.purpose}</small>}
                  </Button>
                ))}
              </div>
              {loading && <p role="status">{t('knowledge.loading')}</p>}
              {!loading && !failed && !bases.length && (
                <p>{t('knowledge.taskContext.noTargets')}</p>
              )}
              {failed && <p role="alert">{t('knowledge.failed')}</p>}
              {failed ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => (cursor ? void more() : setRefresh((value) => value + 1))}
                >
                  {t('knowledge.refresh')}
                </Button>
              ) : (
                cursor && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={loading}
                    onClick={() => void more()}
                  >
                    {t('knowledge.moreBases')}
                  </Button>
                )
              )}
            </div>
          ) : (
            <>
              <div className="knowledge-input-info">
                <strong className="knowledge-input-name">{context.baseName}</strong>
                {detail && (
                  <div className="knowledge-input-detail">
                    {context.action === 'import' && (
                      <FolderOpen aria-hidden="true" className="size-icon-sm" />
                    )}
                    <span>{detail}</span>
                  </div>
                )}
              </div>
              {controls && (
                <div className="knowledge-input-controls">
                  {context.action !== 'continue' && (
                    <Button
                      ref={changeButton}
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={controls.disabled}
                      onClick={() => setChoosing(true)}
                    >
                      {t('knowledge.taskContext.change')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={controls.disabled}
                    onClick={controls.onRemove}
                  >
                    <X aria-hidden="true" className="size-icon-sm" />
                    {t('knowledge.taskContext.remove')}
                  </Button>
                </div>
              )}
            </>
          )}
        </PopoverContent>
      </Popover>
    </span>
  );
}
