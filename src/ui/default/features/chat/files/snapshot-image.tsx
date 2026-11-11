import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  LocalImagesApi,
  MessageImage,
  MessageImageInput,
} from '../../../../../shared/contracts/local-images';
import type { ImageAnnotationsApi } from '../../../../../shared/contracts/image-annotation';
import { ImageViewer } from '../../../components/image-viewer';
import { Button } from '../../../components/ui/button';
import { Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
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
  const name = value.path?.split(/[\\/]/).at(-1) ?? input.source;
  const info = (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={t('files.image.info')}>
          <Info size={15} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="image-metadata-popover">
        <strong>{t(current ? 'files.image.current' : 'files.image.snapshot')}</strong>
        <p className="image-metadata-path">{value.path ?? input.source}</p>
        <p>{t('files.image.capturedAt', { time: new Date(value.capturedAt).toLocaleString() })}</p>
        {error && <p role="alert">{t('files.image.unavailable')}</p>}
        <Button
          variant="ghost"
          size="sm"
          disabled={loading || annotating}
          onClick={() => {
            if (current) setCurrent(null);
            else void showCurrent();
          }}
        >
          {t(
            loading
              ? 'files.image.loading'
              : current
                ? 'files.image.showSnapshot'
                : 'files.image.showCurrent',
          )}
        </Button>
      </PopoverContent>
    </Popover>
  );
  return (
    <>
      {!current && value.image && annotations ? (
        <AnnotationPanel
          api={annotations}
          target={input}
          image={value.image}
          language={resolved}
          name={name}
          actions={info}
          onModeChange={(value) => {
            annotatingRef.current = value;
            setAnnotating(value);
          }}
          onInsertText={onInsertText}
          draftSessionId={draftSessionId}
        />
      ) : value.image ? (
        <ImageViewer
          key={current ? 'current' : 'snapshot'}
          image={value.image}
          name={name}
          actions={
            <>
              <span className="image-source-label">
                {t(current ? 'files.image.current' : 'files.image.snapshot')}
              </span>
              {info}
            </>
          }
        />
      ) : null}
    </>
  );
}
