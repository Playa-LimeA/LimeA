import { lazy, Suspense, useMemo } from 'react';
import type { CSSProperties } from 'react';
import { Check, ChevronRight, Image as ImageIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AppIcon } from './app-icon';
import type { GameEntry } from './game-registry';
import { WALLPAPERS, type WallpaperId } from './wallpapers';

const WALLPAPER_TINT = ['#4fb6ec', '#1f5fa8'] as const;

export function GameApp({ game, onExit }: { game: GameEntry; onExit: () => void }) {
  const Page = useMemo(() => (game.load ? lazy(game.load) : undefined), [game]);
  if (Page)
    return (
      <Suspense fallback={null}>
        <Page onExit={onExit} />
      </Suspense>
    );
  return <ComingSoon game={game} />;
}

function ComingSoon({ game }: { game: GameEntry }) {
  const { t } = useTranslation('shell');
  const style = { '--icon-from': game.tint[0], '--icon-to': game.tint[1] } as CSSProperties;
  return (
    <section className="game-coming-soon" style={style}>
      <div className="gc-splash-art">
        {game.cover && <img alt="" draggable={false} src={game.cover} />}
      </div>
      <div className="gc-splash-body">
        <AppIcon glyph={game.glyph} image={game.icon} size="splash" tint={game.tint} />
        <h1 className="gc-splash-title">{t(game.nameKey)}</h1>
        <p className="gc-splash-description">{t(game.descriptionKey)}</p>
        <button className="gc-splash-action" disabled type="button">
          {t('gameCenter.comingSoon')}
        </button>
        <p className="gc-splash-note">{t('gameCenter.comingSoonBody')}</p>
      </div>
    </section>
  );
}

export function SettingsApp({
  wallpaper,
  onWallpaperChange,
}: {
  wallpaper: WallpaperId;
  onWallpaperChange: (id: WallpaperId) => void;
}) {
  const { t } = useTranslation('shell');
  const current = WALLPAPERS.find((item) => item.id === wallpaper) ?? WALLPAPERS[0]!;
  return (
    <div className="gc-settings">
      <aside className="gc-settings-sidebar">
        <h1 className="gc-settings-large-title">{t('gameCenter.settings.name')}</h1>
        <ul className="gc-settings-group">
          <li>
            <button aria-current="page" className="gc-settings-row" type="button">
              <AppIcon glyph={ImageIcon} size="row" tint={WALLPAPER_TINT} />
              <span className="gc-settings-row-label">{t('gameCenter.settings.wallpaper')}</span>
              <ChevronRight aria-hidden="true" className="gc-settings-chevron" />
            </button>
          </li>
        </ul>
      </aside>
      <section aria-labelledby="gc-wallpaper-title" className="gc-settings-detail">
        <h2 className="gc-settings-title" id="gc-wallpaper-title">
          {t('gameCenter.settings.wallpaper')}
        </h2>

        <h3 className="gc-settings-section">{t('gameCenter.settings.wallpaperCurrent')}</h3>
        <div className="gc-settings-card gc-wallpaper-current">
          <WallpaperPreview id={current.id} large />
          <p className="gc-wallpaper-current-name">{t(current.nameKey)}</p>
        </div>

        <h3 className="gc-settings-section" id="gc-wallpaper-choose">
          {t('gameCenter.settings.wallpaperChoose')}
        </h3>
        <div
          aria-labelledby="gc-wallpaper-choose"
          className="gc-settings-card gc-wallpaper-grid"
          role="radiogroup"
        >
          {WALLPAPERS.map((item) => {
            const selected = item.id === wallpaper;
            return (
              <button
                aria-checked={selected}
                className="gc-wallpaper-option"
                data-wallpaper-option={item.id}
                key={item.id}
                onClick={() => onWallpaperChange(item.id)}
                role="radio"
                type="button"
              >
                <WallpaperPreview id={item.id} />
                <span className="gc-wallpaper-option-name">
                  {selected && <Check aria-hidden="true" className="gc-wallpaper-check" />}
                  {t(item.nameKey)}
                </span>
              </button>
            );
          })}
        </div>
        <p className="gc-settings-footnote">{t('gameCenter.settings.wallpaperNote')}</p>
      </section>
    </div>
  );
}

/** 墙纸缩略图：画出同一张墙纸上的一小块主屏，让用户看到图标落在上面的样子。 */
function WallpaperPreview({ id, large = false }: { id: WallpaperId; large?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="gc-wallpaper gc-wallpaper-preview"
      data-large={large}
      data-wallpaper={id}
    >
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
