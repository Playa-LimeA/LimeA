import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  LocalImagesApi,
  MessageImage,
  MessageImageInput,
} from '../../../../../shared/contracts/local-images';
import type { ImageAnnotationsApi } from '../../../../../shared/contracts/image-annotation';
import { ImageViewer } from '../../../components/image-viewer';
import { Button } from '../../../components/ui/button';
import { AnnotationPanel } from '../../annotation/annotation-panel';

export function SnapshotImage({
  snapshot,
  input,
  getImage,
  onCurrent,
  annotations,
  language,
  onInsertText,
  draftSessionId,
}: {
  snapshot: MessageImage;
  input: MessageImageInput;
  getImage: LocalImagesApi['getMessageImage'];
  onCurrent?: (() => void) | undefined;
  annotations?: ImageAnnotationsApi | undefined;
  language?: 'zh-CN' | 'en-US';
  onInsertText?: ((text: string, sessionId: string) => boolean) | undefined;
  draftSessionId?: string | null | undefined;
}) {
  const { t, i18n } = useTranslation('shell');
  const resolved =
    language ?? (i18n.resolvedLanguage?.toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN');
  const [annotating, setAnnotating] = useState(false);
  const annotatingRef = useRef(false);
  useEffect(() => {
    annotatingRef.current = annotating;
  }, [annotating]);
  const [current, setCurrent] = useState<MessageImage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const value = current ?? snapshot;
  async function showCurrent() {
    if (annotating) return;
    if (onCurrent) {
      onCurrent();
      return;
    }
    setLoading(true);
    setError(false);
    try {
      const next = await getImage({ ...input, current: true });
      // 请求在途时用户可能已经开始标注：此时直接丢弃结果，不算读取失败。
      if (next.state === 'ready') {
        if (!annotatingRef.current) setCurrent(next);
      } else setError(true);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <div className="image-snapshot-header">
        <span>
          {t(current ? 'files.image.current' : 'files.image.snapshot')} ·{' '}
          {new Date(value.capturedAt).toLocaleString()}
        </span>
        {error && <span role="status">{t('files.image.unavailable')}</span>}
      </div>
      {annotating && !current && value.image && annotations ? (
        <AnnotationPanel
          api={annotations}
          target={input}
          image={value.image}
          language={resolved}
          onClose={() => setAnnotating(false)}
          onInsertText={onInsertText}
          draftSessionId={draftSessionId}
        />
      ) : null}
      {value.image && !annotating && (
        <ImageViewer
          key={current ? 'current' : 'snapshot'}
          image={value.image}
          name={value.path?.split(/[\\/]/).at(-1) ?? input.source}
          actions={
            <>
              {annotations && !current ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loading}
                  onClick={() => setAnnotating(true)}
                >
                  {t('annotation.annotate')}
                </Button>
              ) : null}
              {current ? (
                <Button variant="ghost" size="sm" onClick={() => setCurrent(null)}>
                  {t('files.image.showSnapshot')}
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={loading || annotating}
                  onClick={() => {
                    void showCurrent();
                  }}
                >
                  {t(loading ? 'files.image.loading' : 'files.image.showCurrent')}
                </Button>
              )}
            </>
          }
        />
      )}
    </>
  );
}
