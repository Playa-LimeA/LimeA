import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  LocalImagesApi,
  MessageImage,
  MessageImageInput,
} from '../../../../../shared/contracts/local-images';
import { ImageViewer } from '../../../components/image-viewer';
import { Button } from '../../../components/ui/button';

export function SnapshotImage({
  snapshot,
  input,
  getImage,
  onCurrent,
}: {
  snapshot: MessageImage;
  input: MessageImageInput;
  getImage: LocalImagesApi['getMessageImage'];
  onCurrent?: (() => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  const [current, setCurrent] = useState<MessageImage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const value = current ?? snapshot;
  async function showCurrent() {
    if (onCurrent) {
      onCurrent();
      return;
    }
    setLoading(true);
    setError(false);
    try {
      const next = await getImage({ ...input, current: true });
      if (next.state === 'ready') setCurrent(next);
      else setError(true);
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
      {value.image && (
        <ImageViewer
          key={current ? 'current' : 'snapshot'}
          image={value.image}
          name={value.path?.split(/[\\/]/).at(-1) ?? input.source}
          actions={
            <>
              {current ? (
                <Button variant="ghost" size="sm" onClick={() => setCurrent(null)}>
                  {t('files.image.showSnapshot')}
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={loading}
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
