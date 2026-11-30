import { useCallback, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { ChatToolView } from '../../../../shared/contracts/tools/tool';
import type { ImageGenerationApi } from '../../../../shared/contracts/image-generation';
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
  loaded: (id: string, value: string | null) => void;
}) {
  useEffect(() => {
    let active = true;
    void read({ executionId: id, sessionId, messageId })
      .then(async ({ data, mediaType }) => {
        if (!active) return;
        const url = await imagePreviewUrl(data, mediaType);
        if (active) loaded(id, url);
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
}: {
  views: ChatToolView[];
  sessionId: string;
  messageId: string;
  selection?: { id: string } | undefined;
}) {
  const { t } = useTranslation('shell');
  const read = useContext(LocalImageHostContext)?.generated;
  const [sources, setSources] = useState<Record<string, string | null>>({});
  const [shadow, setShadow] = useState<ShadowRoot | null>(null);
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const root = node.shadowRoot ?? node.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [galleryStyle];
    setShadow(root);
  }, []);
  const loaded = useCallback(
    (id: string, value: string | null) => setSources((prev) => ({ ...prev, [id]: value })),
    [],
  );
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
        code.includes('denied')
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
    <div ref={mount} className="chat-generation-gallery">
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
      {shadow &&
        createPortal(<ImageGallery items={items} labels={labels} selection={selection} />, shadow)}
    </div>
  );
}
