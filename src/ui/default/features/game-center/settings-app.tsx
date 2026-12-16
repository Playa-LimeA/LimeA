import { useRef, useState } from 'react';
import {
  Bot,
  Check,
  Image as ImageIcon,
  LoaderCircle,
  Palette,
  Plus,
  Search,
  VenetianMask,
  Volume2,
  X,
} from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { SoundSection } from './audio/sound-settings';
import { CharacterModelsSection } from './character-models';
import { DrawGuessSettingsSection } from './draw-guess-settings';
import { UndercoverSettingsSection } from './undercover-settings';
import { MysteryScriptSettingsSection } from './mystery-script-settings';
import { useTranslation } from 'react-i18next';
import { AppIcon } from './app-icon';
import {
  CUSTOM_WALLPAPER_LIMIT,
  CUSTOM_WALLPAPER_TYPES,
  CustomWallpaperError,
  type CustomWallpaperErrorCode,
  type CustomWallpaper,
} from './custom-wallpapers';
import type { ActiveWallpaper, WallpaperState } from './use-wallpaper';
import { customChoice, WALLPAPERS, type WallpaperId } from './wallpapers';

const WALLPAPER_TINT = ['#4fb6ec', '#1f5fa8'] as const;
const MODELS_TINT = ['#b48cf2', '#5b3aa8'] as const;
const SOUND_TINT = ['#ff8a65', '#d8433b'] as const;
const DRAW_GUESS_TINT = ['#4c6fff', '#2230a8'] as const;
const UNDERCOVER_TINT = ['#3c8a63', '#173a29'] as const;
const MYSTERY_SCRIPT_TINT = ['#8a7ee8', '#30287a'] as const;

type SettingsPage =
  'wallpaper' | 'sound' | 'models' | 'draw-guess' | 'undercover' | 'mystery-script';

type Notice = CustomWallpaperErrorCode | 'load';

export function SettingsApp({
  wallpaper,
  services,
}: {
  wallpaper: WallpaperState;
  services: DesktopApi;
}) {
  const { t } = useTranslation('shell');
  const [page, setPage] = useState<SettingsPage>('wallpaper');
  const pages = [
    {
      id: 'wallpaper' as const,
      glyph: ImageIcon,
      tint: WALLPAPER_TINT,
      label: t('gameCenter.settings.wallpaper'),
    },
    {
      id: 'sound' as const,
      glyph: Volume2,
      tint: SOUND_TINT,
      label: t('gameCenter.settings.sound'),
    },
    {
      id: 'models' as const,
      glyph: Bot,
      tint: MODELS_TINT,
      label: t('gameCenter.settings.characterModels'),
    },
    {
      id: 'draw-guess' as const,
      glyph: Palette,
      tint: DRAW_GUESS_TINT,
      label: t('gameCenter.games.draw-guess.name'),
    },
    {
      id: 'undercover' as const,
      glyph: VenetianMask,
      tint: UNDERCOVER_TINT,
      label: t('gameCenter.games.undercover.name'),
    },
    {
      id: 'mystery-script' as const,
      glyph: Search,
      tint: MYSTERY_SCRIPT_TINT,
      label: t('gameCenter.games.mystery-script.name'),
    },
  ];
  const current = pages.find((item) => item.id === page)!;
  return (
    <div className="gc-settings">
      <aside className="gc-settings-sidebar">
        <h1 className="gc-settings-large-title">{t('gameCenter.settings.name')}</h1>
        <ul className="gc-settings-group">
          {pages.map((item) => (
            <li key={item.id}>
              <button
                aria-current={page === item.id ? 'page' : undefined}
                className="gc-settings-row"
                data-settings-page={item.id}
                onClick={() => setPage(item.id)}
                type="button"
              >
                <AppIcon glyph={item.glyph} size="row" tint={item.tint} />
                <span className="gc-settings-row-label">{item.label}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <section aria-labelledby="gc-settings-page-title" className="gc-settings-detail">
        <h2 className="gc-settings-title" id="gc-settings-page-title">
          {current.label}
        </h2>
        {page === 'wallpaper' ? (
          <WallpaperSection wallpaper={wallpaper} />
        ) : page === 'sound' ? (
          <SoundSection />
        ) : page === 'models' ? (
          <CharacterModelsSection services={services} />
        ) : page === 'draw-guess' ? (
          <DrawGuessSettingsSection services={services} />
        ) : page === 'undercover' ? (
          <UndercoverSettingsSection services={services} />
        ) : (
          <MysteryScriptSettingsSection services={services} />
        )}
      </section>
    </div>
  );
}

function WallpaperSection({ wallpaper }: { wallpaper: WallpaperState }) {
  const { t } = useTranslation('shell');
  return (
    <>
      <h3 className="gc-settings-section">{t('gameCenter.settings.wallpaperCurrent')}</h3>
      <div className="gc-settings-card gc-wallpaper-current">
        <WallpaperPreview active={wallpaper.active} large />
        <p className="gc-wallpaper-current-name">
          <ActiveName active={wallpaper.active} />
        </p>
      </div>

      <h3 className="gc-settings-section" id="gc-wallpaper-choose">
        {t('gameCenter.settings.wallpaperChoose')}
      </h3>
      <div
        aria-labelledby="gc-wallpaper-choose"
        className="gc-settings-card gc-wallpaper-grid"
        role="radiogroup"
      >
        {WALLPAPERS.map((item) => (
          <WallpaperOption
            active={{ kind: 'builtin', id: item.id }}
            key={item.id}
            label={t(item.nameKey)}
            onSelect={() => wallpaper.select(item.id)}
            optionId={item.id}
            selected={wallpaper.choice === item.id}
          />
        ))}
      </div>

      <PhotoSection wallpaper={wallpaper} />

      <p className="gc-settings-footnote">{t('gameCenter.settings.wallpaperNote')}</p>
    </>
  );
}

function PhotoSection({ wallpaper }: { wallpaper: WallpaperState }) {
  const { t } = useTranslation('shell');
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const full = wallpaper.photos.length >= CUSTOM_WALLPAPER_LIMIT;
  const unavailable = wallpaper.photosStatus !== 'ready';
  const shownNotice: Notice | undefined =
    notice ?? (wallpaper.photosStatus === 'error' ? 'load' : undefined);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
    } catch (error) {
      setNotice(error instanceof CustomWallpaperError ? error.code : 'save');
    } finally {
      setBusy(false);
    }
  };

  const onFiles = (files: FileList | null): void => {
    const file = files?.[0];
    if (input.current) input.current.value = '';
    if (!file) return;
    void run(() => wallpaper.addPhoto(file));
  };

  return (
    <>
      <h3 className="gc-settings-section" id="gc-wallpaper-photos">
        {t('gameCenter.settings.photos')}
      </h3>
      <div className="gc-settings-card">
        <div
          aria-busy={busy || undefined}
          aria-labelledby="gc-wallpaper-photos"
          className="gc-wallpaper-grid"
          role="radiogroup"
        >
          <button
            aria-describedby="gc-wallpaper-add-hint"
            className="gc-wallpaper-add"
            data-wallpaper-add
            disabled={busy || unavailable || full}
            onClick={() => input.current?.click()}
            type="button"
          >
            <span aria-hidden="true" className="gc-wallpaper-add-tile">
              {busy ? (
                <LoaderCircle className="gc-wallpaper-add-icon gc-spin" />
              ) : (
                <Plus className="gc-wallpaper-add-icon" />
              )}
            </span>
            <span className="gc-wallpaper-option-name">
              {busy ? t('gameCenter.settings.processing') : t('gameCenter.settings.addPhoto')}
            </span>
          </button>
          {wallpaper.photos.map((photo) => (
            <PhotoOption
              disabled={busy}
              key={photo.id}
              onRemove={() => void run(() => wallpaper.removePhoto(photo.id))}
              onSelect={() => wallpaper.select(customChoice(photo.id))}
              photo={photo}
              selected={wallpaper.choice === customChoice(photo.id)}
            />
          ))}
        </div>
        <input
          accept={CUSTOM_WALLPAPER_TYPES.join(',')}
          className="sr-only"
          data-wallpaper-input
          onChange={(event) => onFiles(event.currentTarget.files)}
          ref={input}
          tabIndex={-1}
          type="file"
        />
        <p
          className="gc-wallpaper-photo-status"
          data-error={shownNotice ? true : undefined}
          id="gc-wallpaper-add-hint"
          role={shownNotice ? 'alert' : undefined}
        >
          {shownNotice
            ? t(`gameCenter.settings.errors.${shownNotice}`)
            : t('gameCenter.settings.addPhotoHint')}
        </p>
      </div>
    </>
  );
}

function PhotoOption({
  photo,
  selected,
  disabled,
  onSelect,
  onRemove,
}: {
  photo: CustomWallpaper;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('shell');
  const label = photo.name || t('gameCenter.settings.photoFallbackName');
  return (
    <div className="gc-wallpaper-photo-option">
      <WallpaperOption
        active={{ kind: 'photo', photo }}
        label={label}
        onSelect={onSelect}
        optionId={`photo:${photo.id}`}
        selected={selected}
      />
      <button
        aria-label={t('gameCenter.settings.removePhoto', { name: label })}
        className="gc-wallpaper-remove"
        data-wallpaper-remove={photo.id}
        disabled={disabled}
        onClick={onRemove}
        title={t('gameCenter.settings.removePhoto', { name: label })}
        type="button"
      >
        <X aria-hidden="true" strokeWidth={2.5} />
      </button>
    </div>
  );
}

function WallpaperOption({
  active,
  label,
  optionId,
  selected,
  onSelect,
}: {
  active: ActiveWallpaper;
  label: string;
  optionId: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      aria-checked={selected}
      className="gc-wallpaper-option"
      data-wallpaper-option={optionId}
      onClick={onSelect}
      role="radio"
      type="button"
    >
      <WallpaperPreview active={active} />
      <span className="gc-wallpaper-option-name">
        {selected && <Check aria-hidden="true" className="gc-wallpaper-check" />}
        <span className="gc-wallpaper-option-label">{label}</span>
      </span>
    </button>
  );
}

function ActiveName({ active }: { active: ActiveWallpaper }) {
  const { t } = useTranslation('shell');
  if (active.kind === 'photo')
    return <>{active.photo.name || t('gameCenter.settings.photoFallbackName')}</>;
  if (active.kind === 'pending') return <>{t('gameCenter.settings.photoFallbackName')}</>;
  const builtin = WALLPAPERS.find((item) => item.id === active.id) ?? WALLPAPERS[0]!;
  return <>{t(builtin.nameKey)}</>;
}

/** 墙纸缩略图：画出同一张墙纸上的一小块主屏，让用户看到图标落在上面的样子。 */
export function WallpaperPreview({
  active,
  large = false,
}: {
  active: ActiveWallpaper;
  large?: boolean;
}) {
  const id: WallpaperId | 'custom' = active.kind === 'builtin' ? active.id : 'custom';
  return (
    <span
      aria-hidden="true"
      className="gc-wallpaper gc-wallpaper-preview"
      data-ink={active.kind === 'photo' ? active.photo.ink : undefined}
      data-large={large}
      data-wallpaper={id}
    >
      {active.kind === 'photo' && (
        <img alt="" className="gc-wallpaper-photo" draggable={false} src={active.photo.image} />
      )}
      <span className="gc-preview-icons">
        <span />
        <span />
        <span />
        <span />
      </span>
      <span className="gc-preview-dock gc-material" />
    </span>
  );
}
