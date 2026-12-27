import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { GameHomeSummary } from '../../../../shared/contracts/game-center';
import { WindowControls } from '../../components/window-controls';
import { useAppearanceSettings } from '../../theme/appearance-settings-context';
import { GameAudioProvider } from './audio/audio-context';
import { GameApp } from './apps';
import { findGame, readRecentGames, rememberRecentGame, type GameId } from './game-registry';
import { HomeScreen, launchKey, type LaunchTarget } from './home-screen';
import { useNow } from './use-now';
import { SettingsApp } from './settings-app';
import { useWallpaper } from './use-wallpaper';
import './game-center.css';
import './wallpapers.css';

const LANGUAGE_KEY = 'limea.language';
const OPEN_MS = 460;
const CLOSE_MS = 380;
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
const ICON_RADIUS = 22;

interface OpenApp {
  target: LaunchTarget;
  /** 打开时所点的图标标识，收起时缩回它。 */
  originKey: string;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 把图标在应用层内的位置换成 clip-path inset，供应用从图标展开或缩回图标。 */
function insetFrom(origin: Element | null, layer: HTMLElement): string | undefined {
  if (!origin) return undefined;
  const icon = origin.querySelector('.gc-icon') ?? origin;
  const from = icon.getBoundingClientRect();
  const box = layer.getBoundingClientRect();
  if (from.width === 0 || box.width === 0) return undefined;
  const top = from.top - box.top;
  const left = from.left - box.left;
  const right = box.right - from.right;
  const bottom = box.bottom - from.bottom;
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${ICON_RADIUS}px)`;
}

/** 游戏中心窗口只能调用窗口控制、外观读取和系统语言，不挂载工作区和插件能力。 */
export function GameCenterApp({ services }: { services: DesktopApi }) {
  const { t, i18n } = useTranslation('shell');
  const { reload } = useAppearanceSettings();
  const wallpaper = useWallpaper();
  const [recent, setRecent] = useState<GameId[]>(readRecentGames);
  const [open, setOpen] = useState<OpenApp | undefined>(undefined);
  const [summary, setSummary] = useState<GameHomeSummary>();
  const atHome = !open;

  // 回到主屏时刷新小组件：刚下完或暂停的对局、刚一起玩过的角色。
  useEffect(() => {
    if (!atHome) return;
    let cancelled = false;
    services
      .gameCenterRequest({ op: 'home-summary' })
      .then((response) => {
        if (!cancelled && response.op === 'home-summary') setSummary(response);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [atHome, services]);
  const [closing, setClosing] = useState(false);
  const layer = useRef<HTMLDivElement>(null);
  const animation = useRef<Animation | undefined>(undefined);

  useEffect(() => {
    document.title = t('gameCenter.windowTitle');
  }, [t]);

  // 主窗口改外观或语言后，回到本窗口时跟上。
  useEffect(() => {
    const onFocus = (): void => reload();
    const onStorage = (event: StorageEvent): void => {
      if (event.key === LANGUAGE_KEY && event.newValue && event.newValue !== i18n.language)
        void i18n.changeLanguage(event.newValue).catch(() => undefined);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('storage', onStorage);
    };
  }, [i18n, reload]);

  const launch = useCallback((target: LaunchTarget, origin: HTMLElement) => {
    // 程序坞里的最近记录在应用打开后才更新，收起时仍能缩回原来的图标。
    animation.current?.cancel();
    setClosing(false);
    setOpen({ target, originKey: origin.dataset.launchId ?? launchKey(target) });
  }, []);

  // 打开：应用画面从所点图标的位置和圆角展开到整个窗口。
  useLayoutEffect(() => {
    const element = layer.current;
    if (!open || !element) return;
    const from = insetFrom(document.querySelector(`[data-launch-id="${open.originKey}"]`), element);
    animation.current =
      prefersReducedMotion() || !from
        ? element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
        : element.animate(
            [
              { clipPath: from, opacity: 0.6 },
              { clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 },
            ],
            { duration: OPEN_MS, easing: EASE_OUT },
          );
    element.focus({ preventScroll: true });
  }, [open]);

  const goHome = useCallback(() => {
    const element = layer.current;
    if (!open || closing || !element) return;
    setClosing(true);
    const origin = document.querySelector<HTMLElement>(`[data-launch-id="${open.originKey}"]`);
    const to = insetFrom(origin, element);
    const finish = (): void => {
      setOpen(undefined);
      setClosing(false);
      if (open.target.kind === 'game') setRecent(rememberRecentGame(open.target.id));
      origin?.focus({ preventScroll: true });
    };
    animation.current?.cancel();
    const running =
      prefersReducedMotion() || !to
        ? element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' })
        : element.animate(
            [
              { clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 },
              { clipPath: to, opacity: 0.2 },
            ],
            { duration: CLOSE_MS, easing: EASE_OUT, fill: 'forwards' },
          );
    animation.current = running;
    running.onfinish = finish;
  }, [closing, open]);

  // A live match may ask for confirmation. GameApp.onExit is the already confirmed path.
  const requestHome = useCallback(() => {
    if (window.dispatchEvent(new Event('game-center:before-home', { cancelable: true }))) goHome();
  }, [goHome]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) requestHome();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [requestHome, open]);

  const game = open?.target.kind === 'game' ? findGame(open.target.id) : undefined;
  const appName = game
    ? t(game.nameKey)
    : open?.target.kind === 'settings'
      ? t('gameCenter.settings.name')
      : undefined;

  return (
    <GameAudioProvider>
      <div
        className="game-center gc-wallpaper"
        data-app-open={Boolean(open)}
        data-open-app={open?.target.kind}
        data-game-ink={game?.statusInk}
        data-ink={wallpaper.active.kind === 'photo' ? wallpaper.active.photo.ink : undefined}
        data-wallpaper={wallpaper.active.kind === 'builtin' ? wallpaper.active.id : 'custom'}
      >
        {wallpaper.active.kind === 'photo' && (
          <img
            alt=""
            className="gc-wallpaper-photo"
            draggable={false}
            src={wallpaper.active.photo.image}
          />
        )}
        <StatusBar
          appName={appName}
          onHome={open && !game?.hideStatusBack ? requestHome : undefined}
          services={services}
        />
        <main className="gc-stage">
          <HomeScreen hidden={Boolean(open)} onLaunch={launch} recent={recent} summary={summary} />
          {open && (
            <div
              aria-label={appName}
              className="gc-app-layer"
              data-app={open.target.kind}
              ref={layer}
              role="region"
              tabIndex={-1}
            >
              <div className="gc-app-content">
                {game ? (
                  <GameApp
                    game={game}
                    onExit={goHome}
                    resumeMatchId={
                      open.target.kind === 'game' ? open.target.resumeMatchId : undefined
                    }
                    services={services}
                  />
                ) : (
                  <SettingsApp services={services} wallpaper={wallpaper} />
                )}
              </div>
              <button
                aria-label={t('gameCenter.homeIndicator')}
                className="gc-home-indicator"
                onClick={requestHome}
                title={t('gameCenter.homeIndicator')}
                type="button"
              />
            </div>
          )}
        </main>
      </div>
    </GameAudioProvider>
  );
}

function StatusBar({
  services,
  appName,
  onHome,
}: {
  services: DesktopApi;
  appName: string | undefined;
  onHome: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation('shell');
  const now = useNow();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  const date = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    weekday: 'short',
  }).format(now);
  return (
    <header className="app-titlebar gc-statusbar">
      <div className="gc-statusbar-start">
        {onHome && (
          <button
            aria-label={t('gameCenter.back')}
            className="game-center-back"
            onClick={onHome}
            title={t('gameCenter.back')}
            type="button"
          >
            <ChevronLeft aria-hidden="true" className="size-icon-md" strokeWidth={2} />
            <span>{t('gameCenter.home')}</span>
          </button>
        )}
        {appName === undefined && (
          <p className="gc-statusbar-clock">
            <time dateTime={now.toISOString()}>{time}</time>
            <span>{date}</span>
          </p>
        )}
      </div>
      <h1 className="gc-statusbar-title">{appName ?? t('gameCenter.title')}</h1>
      <WindowControls services={services} />
    </header>
  );
}
