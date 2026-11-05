import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url';
import type { RenderTask } from 'pdfjs-dist';
import type { KnowledgeApi, KnowledgeTextView } from '../../../../shared/contracts/knowledge-api';
import { Button } from '../../components/ui/button';

GlobalWorkerOptions.workerSrc = workerUrl;

export function KnowledgePdfPage({
  api,
  baseId,
  source,
}: {
  api: KnowledgeApi;
  baseId: string;
  source: NonNullable<KnowledgeTextView['pdf']>;
}) {
  const { t } = useTranslation('shell');
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pageNumber, setPageNumber] = useState(source.page);
  const [pages, setPages] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setPageNumber(source.page);
  }, [source]);
  useEffect(() => {
    let current = true;
    setFailed(false);
    setLoading(true);
    class ManagedRange extends PDFDataRangeTransport {
      override requestDataRange(begin: number, end: number) {
        void (async () => {
          for (let offset = begin; offset < end && current; offset += 1048576) {
            const reply = await api.knowledgeRequest({
              action: 'readSourceBytes',
              baseId,
              sourceVersionId: source.sourceVersionId,
              offset,
              length: Math.min(end - offset, 1048576),
            });
            if (
              !reply.bytes ||
              reply.bytes.offset !== offset ||
              reply.bytes.totalBytes !== source.byteLength
            )
              throw new Error('knowledge-bytes-invalid');
            if (current)
              this.onDataRange(
                offset,
                Uint8Array.from(atob(reply.bytes.base64), (character) => character.charCodeAt(0)),
              );
          }
        })().catch(() => {
          if (current) {
            setFailed(true);
            setLoading(false);
          }
        });
      }
    }
    const range = new ManagedRange(source.byteLength, null);
    const resources = new URL('pdf-resources/', document.baseURI).href;
    const task = getDocument({
      range,
      rangeChunkSize: 65536,
      disableAutoFetch: true,
      disableStream: true,
      enableXfa: false,
      cMapUrl: `${resources}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${resources}standard_fonts/`,
      wasmUrl: `${resources}wasm/`,
    });
    let render: RenderTask | undefined;
    void task.promise
      .then(async (pdf) => {
        if (!current) return;
        setPages(pdf.numPages);
        const page = await pdf.getPage(Math.min(Math.max(pageNumber, 1), pdf.numPages));
        if (!current || !canvas.current) return;
        const viewport = page.getViewport({ scale: 1.3 });
        canvas.current.width = viewport.width;
        canvas.current.height = viewport.height;
        const rendering = page.render({ canvas: canvas.current, viewport });
        render = rendering;
        await rendering.promise;
        if (current) setLoading(false);
      })
      .catch(() => {
        if (current) {
          setFailed(true);
          setLoading(false);
        }
      });
    return () => {
      current = false;
      render?.cancel();
      void task.destroy();
    };
  }, [api, baseId, source.sourceVersionId, source.byteLength, pageNumber]);
  return (
    <section className="knowledge-pdf-preview" aria-label={t('knowledge.pdfOriginal')}>
      <div className="knowledge-actions">
        <Button
          variant="outline"
          disabled={loading || pageNumber <= 1}
          onClick={() => setPageNumber((page) => page - 1)}
        >
          {t('knowledge.previous')}
        </Button>
        <span>{t('knowledge.pdfPage', { page: pageNumber, total: pages || '…' })}</span>
        <Button
          variant="outline"
          disabled={loading || pageNumber >= pages}
          onClick={() => setPageNumber((page) => page + 1)}
        >
          {t('knowledge.next')}
        </Button>
      </div>
      {loading && <p role="status">{t('knowledge.loading')}</p>}
      {failed && <p role="alert">{t('knowledge.pdfFailed')}</p>}
      <canvas ref={canvas} hidden={failed} />
    </section>
  );
}
