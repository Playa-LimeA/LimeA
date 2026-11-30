import { lazy, Suspense, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PreviewImage } from '../../../../shared/contracts/local-images';
import { generatedImageExecutionId } from '../../../../shared/local-image-reference';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../ui/dialog';
import type { GeneratedImagePreviewLoader } from './generated-image-preview-loader';
import { LocalImageHostContext, LocalImageMessageContext } from './local-image';

const ImageViewer = lazy(() =>
  import('../image-viewer').then(({ ImageViewer }) => ({ default: ImageViewer })),
);

export function GeneratedImageReference({
  executionId,
  alt,
  inGallery,
}: {
  executionId: string;
  alt: string;
  inGallery: boolean;
}) {
  const { t } = useTranslation('shell');
  const host = useContext(LocalImageHostContext);
  const message = useContext(LocalImageMessageContext);
  const name = alt || t('imageGeneration.referenceImage');
  if (
    !message ||
    !host?.generatedMessageReferences ||
    !generatedImageExecutionId('generated:' + executionId)
  )
    return <span>{alt}</span>;
  if (inGallery && message.locateGeneratedImage)
    return (
      <button
        type="button"
        className="chat-generated-image-locate"
        title={t('imageGeneration.locateImage')}
        onClick={() => message.locateGeneratedImage?.(executionId)}
      >
        {name}
      </button>
    );

  return (
    <GeneratedImagePreview
      key={`${message.sessionId}:${message.messageId}:${executionId}`}
      executionId={executionId}
      load={message.loadGeneratedImage}
      streaming={message.streaming}
      name={name}
      active={host.generatedMessageReferences.active}
    />
  );
}

function GeneratedImagePreview({
  executionId,
  load,
  streaming,
  name,
  active,
}: {
  executionId: string;
  load: GeneratedImagePreviewLoader | undefined;
  streaming: boolean;
  name: string;
  active: boolean;
}) {
  const { t } = useTranslation('shell');
  const [result, setResult] = useState<{
    source: GeneratedImagePreviewLoader;
    url: string | null;
  }>();
  const [image, setImage] = useState<PreviewImage>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  useEffect(() => {
    // 等完整的助手正文落库后再按其归属校验，流式期间不把尚未可读的记录标成失败。
    if (streaming || !load) return;
    const request = load(executionId);
    if (!request) {
      setResult({ source: load, url: null });
      return;
    }
    let current = true;
    void request.result.then((url) => {
      if (current) setResult({ source: load, url });
    });
    return () => {
      current = false;
      request.release();
    };
  }, [executionId, load, streaming]);
  const visibleResult = result?.source === load ? result : undefined;
  const url = visibleResult?.url;
  const preview = url && image?.dataUrl === url ? image : undefined;
  const status =
    !load || url === null
      ? t('files.image.unavailable')
      : preview
        ? t('imageGeneration.preview')
        : t('files.image.loading');

  return (
    <Dialog open={active && open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="chat-local-image chat-generated-image-reference"
          aria-label={`${name} · ${status}`}
          disabled={!preview}
        >
          {url && (
            <img
              src={url}
              alt={name}
              onLoad={({ currentTarget }) =>
                setImage({
                  dataUrl: url,
                  width: currentTarget.naturalWidth,
                  height: currentTarget.naturalHeight,
                })
              }
              onError={() => {
                if (visibleResult) setResult({ ...visibleResult, url: null });
              }}
            />
          )}
          <span className="chat-local-image-label">
            {name} · {status}
          </span>
        </button>
      </DialogTrigger>
      {preview && (
        <DialogContent
          className="generated-image-preview-dialog"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (!active) event.preventDefault();
          }}
        >
          <DialogTitle className="generated-image-preview-title">{name}</DialogTitle>
          <Suspense fallback={<p role="status">{t('files.image.loading')}</p>}>
            <ImageViewer image={preview} name={name} />
          </Suspense>
        </DialogContent>
      )}
    </Dialog>
  );
}
