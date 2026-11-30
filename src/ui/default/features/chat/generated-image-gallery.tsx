import { useCallback, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { ChatToolView } from '../../../../shared/contracts/tools/tool';
import type {
  GeneratedImageOutput,
  GeneratedImageOutputView,
  ImageGenerationApi,
} from '../../../../shared/contracts/image-generation';
import { parseFileReference, type FileReference } from '../../../../shared/file-reference';
import { LocalImageHostContext } from '../../components/ai-elements/local-image';
import { imagePreviewUrl } from '../../components/image-preview-url';
import {
  ImageGallery,
  type GalleryItem,
} from '../../../../../examples/image-generation/image-gallery';
import style from '../../../../../examples/image-generation/gallery.css?inline';

const galleryStyle = new CSSStyleSheet();
galleryStyle.replaceSync(style);

function ImageLoader({
  id,
  sessionId,
  messageId,
  read,
  loaded,
}: {
  id: string;
  sessionId: string;
  messageId: string;
  read: ImageGenerationApi['getGeneratedImage'];
  loaded: (id: string, value: string | null, output?: GeneratedImageOutputView) => void;
}) {
  useEffect(() => {
    let active = true;
    void read({ executionId: id, sessionId, messageId })
      .then(async ({ data, mediaType, output }) => {
        if (!active) return;
        const url = await imagePreviewUrl(data, mediaType);
        if (active) loaded(id, url, output);
      })
      .catch(() => {
        if (active) loaded(id, null);
      });
    return () => {
      active = false;
    };
  }, [id, sessionId, messageId, read, loaded]);
  return null;
}
export function GeneratedImageGallery({
  views,
  sessionId,
  messageId,
  selection,
  openFile,
}: {
  views: ChatToolView[];
  sessionId: string;
  messageId: string;
  selection?: { id: string } | undefined;
  openFile?: ((reference: FileReference) => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  const host = useContext(LocalImageHostContext);
  const read = host?.generated;
  const retry = host?.retryGeneratedImageOutput;
  const [sources, setSources] = useState<Record<string, string | null>>({});
  const [outputs, setOutputs] = useState<Record<string, GeneratedImageOutputView>>({});
  const [shadow, setShadow] = useState<ShadowRoot | null>(null);
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const root = node.shadowRoot ?? node.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [galleryStyle];
    setShadow(root);
  }, []);
  const loaded = useCallback(
    (id: string, value: string | null, output?: GeneratedImageOutputView) => {
      setSources((prev) => ({ ...prev, [id]: value }));
      if (output) setOutputs((prev) => ({ ...prev, [id]: output }));
    },
    [],
  );
  async function retryOutput(executionId: string, output: GeneratedImageOutputView) {
    if (!retry) return;
    setOutputs((previous) => ({ ...previous, [executionId]: { ...output, status: 'saving' } }));
    const result = await retry({ executionId, sessionId, messageId }).catch(
      (): GeneratedImageOutputView => ({ ...output, status: 'failed' }),
    );
    setOutputs((previous) => ({ ...previous, [executionId]: result }));
  }
  const items = views.map((view, index): GalleryItem => {
    const id = view.executionId;
    const image = view.result?.type === 'generated-image' ? view.result.image : undefined;
    const name = t('imageGeneration.image', { index: index + 1 });
    const base = { id, name, ratio: image?.width && image.height ? image.width / image.height : 1 };
    if (image && sources[id]) return { ...base, status: 'complete', source: sources[id]! };
    let notice: string | undefined;
    if (view.status === 'unknown')
      notice = [
        t('imageGeneration.unknown'),
        view.errorMessage,
        new Date(view.startedAt ?? view.finishedAt ?? 0).toLocaleString(),
      ]
        .filter(Boolean)
        .join(' · ');
    else if (view.status === 'cancelled') notice = t('imageGeneration.cancelled');
    else if (view.status === 'failed') {
      const code = view.errorCode ?? '';
      notice = t(
        code === 'file-write-conflict'
          ? 'imageGeneration.outputConflict'
          : code.includes('denied')
            ? 'imageGeneration.denied'
            : code === 'image-config-changed'
              ? 'imageGeneration.changed'
              : code.includes('reference')
                ? 'imageGeneration.badRef'
                : code === 'image-provider-rejected'
                  ? 'imageGeneration.rejected'
                  : 'imageGeneration.error',
      );
      if (code === 'image-provider-rejected' && view.errorMessage)
        notice += ' · ' + view.errorMessage;
    } else if (image && (!read || sources[id] === null)) notice = t('imageGeneration.missing');
    if (notice) return { ...base, status: 'error', notice };
    return {
      ...base,
      status: 'generating',
      ...(view.approvalPending ? { notice: t('imageGeneration.approval') } : {}),
    };
  });
  const labels = {
    gallery: t('imageGeneration.gallery'),
    carousel: t('imageGeneration.carousel'),
    preview: t('imageGeneration.preview'),
    previous: t('imageGeneration.prev'),
    next: t('imageGeneration.next'),
    select: t('imageGeneration.switchImage'),
    generating: t('imageGeneration.generating'),
    refining: t('imageGeneration.refining'),
    complete: t('imageGeneration.complete'),
    error: t('imageGeneration.error'),
  };
  return (
    <div>
      {read &&
        views
          .filter((v) => v.result?.type === 'generated-image')
          .map((v) => (
            <ImageLoader
              key={v.executionId}
              id={v.executionId}
              sessionId={sessionId}
              messageId={messageId}
              read={read}
              loaded={loaded}
            />
          ))}
      <div ref={mount} className="chat-generation-gallery">
        {shadow &&
          createPortal(
            <ImageGallery items={items} labels={labels} selection={selection} />,
            shadow,
          )}
      </div>
      {views.map((view) => {
        const id = view.executionId;
        const current = outputs[id];
        const output: GeneratedImageOutput | undefined =
          current ?? (view.result?.type === 'generated-image' ? view.result.output : undefined);
        if (!output) return null;
        const reference =
          output.status === 'saved'
            ? parseFileReference(output.path.split('/').map(encodeURIComponent).join('/'))
            : null;
        const label = {
          saved: 'imageGeneration.outputSaved',
          saving: 'imageGeneration.outputSaving',
          unknown: 'imageGeneration.outputUnknown',
          failed:
            output.errorCode === 'file-write-conflict'
              ? 'imageGeneration.outputConflict'
              : 'imageGeneration.outputFailed',
        } as const;
        return (
          <div key={id} className="mt-2 flex flex-wrap items-center gap-x-2 text-sm">
            <span role="status">{t(label[output.status])}</span>
            {reference && openFile ? (
              <button
                className="break-all underline"
                type="button"
                onClick={() => openFile(reference)}
              >
                {output.path}
              </button>
            ) : (
              <span className="break-all">{output.path}</span>
            )}
            {retry &&
              current?.canRetry &&
              (output.status === 'failed' || output.status === 'unknown') && (
                <button
                  className="underline"
                  type="button"
                  onClick={() => void retryOutput(id, current)}
                >
                  {t('imageGeneration.retryOutput')}
                </button>
              )}
          </div>
        );
      })}
    </div>
  );
}
