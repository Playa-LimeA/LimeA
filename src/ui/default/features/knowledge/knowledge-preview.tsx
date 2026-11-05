import { lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  KnowledgeApi,
  KnowledgeRequest,
  KnowledgeTextView,
} from '../../../../shared/contracts/knowledge-api';
import { KnowledgeReferenceContext } from '../../components/ai-elements/knowledge-reference-context';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import './knowledge.css';
import { AssistantMarkdown } from '../chat/assistant-markdown';

const PdfPage = lazy(() =>
  import('./knowledge-pdf-page').then((module) => ({ default: module.KnowledgePdfPage })),
);

export function KnowledgePreview({
  api,
  request,
  onClose,
}: {
  api: KnowledgeApi;
  request: KnowledgeRequest | null;
  onClose(): void;
}) {
  const { t } = useTranslation('shell');
  const references = useContext(KnowledgeReferenceContext);
  const [view, setView] = useState<KnowledgeTextView | null>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    setOffset(0);
    setView(null);
  }, [request]);
  useEffect(() => {
    if (!request) return;
    let current = true;
    setLoading(true);
    setError(false);
    const input = { ...request, offset, maxBytes: 16384 } as KnowledgeRequest;
    void api
      .knowledgeRequest(input)
      .then((reply) => {
        if (current) {
          if (!reply.view) throw new Error('knowledge-view-missing');
          setView(reply.view);
        }
      })
      .catch(() => {
        if (current) {
          setError(true);
          setView(null);
        }
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [api, request, offset]);
  return (
    <Dialog
      open={Boolean(request)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="knowledge-preview-dialog">
        <DialogHeader>
          <DialogTitle>{view?.title ?? t('knowledge.preview')}</DialogTitle>
          <DialogDescription>
            {view ? `${view.versionLabel} · ${view.location}` : t('knowledge.previewHint')}
          </DialogDescription>
        </DialogHeader>
        {loading && <p role="status">{t('knowledge.loading')}</p>}
        {error && <p role="alert">{t('knowledge.referenceFailed')}</p>}
        {view && !loading && (
          <>
            <p className="knowledge-notice">
              {t(`knowledge.versionStatus.${view.status}`)}
              {view.citationId && (
                <> · {t(view.verified ? 'knowledge.verified' : 'knowledge.unverified')}</>
              )}
            </p>
            {view.limitations?.length ? (
              <ul className="knowledge-notice">
                {view.limitations.map((limitation, index) => (
                  <li key={index}>{limitation}</li>
                ))}
              </ul>
            ) : null}
            {view.pdf && view.baseId && (
              <Suspense fallback={<p role="status">{t('knowledge.loading')}</p>}>
                <PdfPage api={api} baseId={view.baseId} source={view.pdf} />
              </Suspense>
            )}
            {view.kind === 'page' ? (
              <Suspense fallback={<p role="status">{t('knowledge.loading')}</p>}>
                <AssistantMarkdown content={view.text} streaming={false} externalMedia={false} />
              </Suspense>
            ) : (
              <pre className="knowledge-source-text">{view.text || t('knowledge.noText')}</pre>
            )}
            {view.citations?.length ? (
              <section>
                <h3>{t('knowledge.sources')}</h3>
                {view.citations.map((citation) => (
                  <Button
                    key={citation.citationId}
                    variant="ghost"
                    onClick={() => references?.onOpen(citation.citationId)}
                  >
                    {citation.label || t('knowledge.viewCitation')}
                  </Button>
                ))}
              </section>
            ) : null}
            <div className="knowledge-actions">
              {offset > 0 && (
                <Button variant="outline" onClick={() => setOffset(0)}>
                  {t('knowledge.first')}
                </Button>
              )}
              {view.nextOffset !== null && (
                <Button variant="outline" onClick={() => setOffset(view.nextOffset!)}>
                  {t('knowledge.next')}
                </Button>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 普通引用点击只打开受管版本，不把预览文本发送给模型。 */
export function KnowledgeReferenceProvider({
  api,
  children,
}: {
  api: KnowledgeApi;
  children: ReactNode;
}) {
  const [request, setRequest] = useState<KnowledgeRequest | null>(null);
  const actions = useRef({
    onOpen: (citationId: string) => setRequest({ action: 'resolveCitation', citationId }),
  }).current;
  return (
    <KnowledgeReferenceContext.Provider value={actions}>
      {children}
      <KnowledgePreview api={api} request={request} onClose={() => setRequest(null)} />
    </KnowledgeReferenceContext.Provider>
  );
}
