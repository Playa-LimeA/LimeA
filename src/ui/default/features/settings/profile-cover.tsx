import { useEffect, useRef, useState } from 'react';
import { ImagePlus, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import defaultCover from '../../assets/profile-cover.webp';
import { Button } from '../../components/ui/button';

const STORAGE_KEY = 'limea.profile.cover';
const COVER_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_DATA_URL_LENGTH = 1024 * 1024;

export function readCover(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value?.startsWith('data:image/webp;base64,') && value.length <= MAX_DATA_URL_LENGTH
      ? value
      : null;
  } catch {
    return null;
  }
}

async function prepareCover(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const aspect = 1600 / 450;
    const width = Math.min(bitmap.width, bitmap.height * aspect);
    const height = width / aspect;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(1600, Math.max(1, Math.round(width)));
    canvas.height = Math.max(1, Math.round(canvas.width / aspect));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(
      bitmap,
      (bitmap.width - width) / 2,
      (bitmap.height - height) / 2,
      width,
      height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const encoded = canvas.toDataURL('image/webp', 0.85);
    if (!encoded.startsWith('data:image/webp;base64,') || encoded.length > MAX_DATA_URL_LENGTH) {
      throw new Error('Cover encoding failed');
    }
    return encoded;
  } finally {
    bitmap.close();
  }
}

export function ProfileCover() {
  const { t } = useTranslation('shell');
  const [cover, setCover] = useState(readCover);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    [],
  );

  async function changeCover(file: File) {
    const request = ++revision.current;
    setError('');
    if (file.size > MAX_FILE_BYTES || !COVER_TYPES.includes(file.type)) {
      setError(t('settings.profilePage.coverInvalid'));
      return;
    }
    setBusy(true);
    try {
      const image = await prepareCover(file);
      if (request !== revision.current) return;
      localStorage.setItem(STORAGE_KEY, image);
      setCover(image);
    } catch {
      if (request === revision.current) setError(t('settings.profilePage.coverFailed'));
    } finally {
      if (request === revision.current) setBusy(false);
    }
  }

  function resetCover() {
    try {
      localStorage.removeItem(STORAGE_KEY);
      setCover(null);
      setError('');
    } catch {
      setError(t('settings.profilePage.coverFailed'));
    }
  }

  return (
    <div className="profile-cover">
      <img
        className="profile-cover-image"
        src={cover ?? defaultCover}
        alt=""
        draggable={false}
        onError={
          cover
            ? () => {
                setCover(null);
                setError(t('settings.profilePage.coverFailed'));
              }
            : undefined
        }
      />
      <div className="profile-cover-actions">
        {cover && (
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={busy}
            aria-label={t('settings.profilePage.resetCover')}
            title={t('settings.profilePage.resetCover')}
            onClick={resetCover}
          >
            <RotateCcw aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <ImagePlus aria-hidden="true" />
          {t('settings.profilePage.changeCover')}
        </Button>
        <input
          hidden
          type="file"
          ref={input}
          accept={COVER_TYPES.join(',')}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void changeCover(file);
          }}
        />
      </div>
      {error && (
        <p className="profile-cover-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
