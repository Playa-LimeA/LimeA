import { installedIcon } from './games/limea-world/pack-storage';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, WheelEvent } from 'react';
import { Gamepad2, Play, Settings, Users } from 'lucide-react';
import type { GameHomeSummary } from '../../../../shared/contracts/game-center';
import { useTranslation } from 'react-i18next';
import { AppIcon } from './app-icon';
import { findGame, GAMES, type GameEntry, type GameId } from './game-registry';
import { computeHomeLayout, type HomeLayout, type HomeMetrics } from './home-layout';
import { useNow } from './use-now';

export type LaunchTarget =
  { kind: 'game'; id: GameId; resumeMatchId?: string } | { kind: 'settings' };

export const SETTINGS_TINT = ['#9aa1ab', '#4d535c'] as const;

const METRICS: HomeMetrics = {
  cellWidth: 128,
  cellHeight: 124,
  paddingInline: 56,
  paddingBlock: 16,
  maxColumns: 8,
};
const PAGE_TURN_COOLDOWN_MS = 480;

export function launchKey(target: LaunchTarget): string {
  return target.kind === 'game' ? `game:${target.id}` : 'settings';
}

interface HomeScreenProps {
  recent: GameId[];
  hidden: boolean;
  summary: GameHomeSummary | undefined;
  onLaunch: (target: LaunchTarget, origin: HTMLElement) => void;
}

export function HomeScreen({ recent, hidden, summary, onLaunch }: HomeScreenProps) {
  const { t } = useTranslation('shell');
  const [worldIcon, setWorldIcon] = useState<string>();
  useEffect(() => {
    if (hidden) return;
    let active = true;
    void installedIcon()
      .catch(() => undefined)
      .then((icon) => {
        if (active) setWorldIcon(icon);
      });
    return () => {
      active = false;
    };
  }, [hidden]);
  const viewport = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<HomeLayout | undefined>(undefined);
  const [page, setPage] = useState(0);
  const lastTurn = useRef(0);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = (): void => {
      const { width, height } = element.getBoundingClientRect();
      if (width > 0 && height > 0)
        setLayout(computeHomeLayout({ width, height }, GAMES.length, METRICS));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const pageCount = layout?.pages.length ?? 1;
  useEffect(() => {
    if (page >= pageCount) setPage(pageCount - 1);
  }, [page, pageCount]);

  const showPage = useCallback((index: number, smooth = true) => {
    const element = viewport.current;
    if (!element) return;
    element.scrollTo({ left: index * element.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // 窗口尺寸变化后保持停在当前页。
  useLayoutEffect(() => {
    showPage(page, false);
  }, [layout, page, showPage]);

  const onScroll = (): void => {
    const element = viewport.current;
    if (!element || element.clientWidth === 0) return;
    const next = Math.round(element.scrollLeft / element.clientWidth);
    if (next !== page) setPage(next);
  };

  // 鼠标滚轮上下滚动也翻页，像触控板左右轻扫。
  const onWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (pageCount < 2 || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const now = performance.now();
    if (now - lastTurn.current < PAGE_TURN_COOLDOWN_MS) return;
    const next = Math.min(pageCount - 1, Math.max(0, page + Math.sign(event.deltaY)));
    if (next === page) return;
    lastTurn.current = now;
    showPage(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    moveIconFocus(event, viewport.current);
  };

  return (
    <div aria-hidden={hidden || undefined} className="gc-home" inert={hidden || undefined}>
      <div
        aria-label={t('gameCenter.pagesLabel')}
        className="gc-pages"
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        onWheel={onWheel}
        ref={viewport}
        role="group"
      >
        {layout?.pages.map((range, index) => (
          <section
            aria-label={t('gameCenter.pageDot', { page: index + 1, total: pageCount })}
            className="gc-page"
            key={index}
            style={
              {
                '--columns': layout.columns,
                '--rows': layout.rows,
                '--cell-width': `${METRICS.cellWidth}px`,
              } as CSSProperties
            }
          >
            {index === 0 &&
              layout.widgets.map((widget) => (
                <Widget
                  columns={widget.columns}
                  id={widget.id}
                  key={widget.id}
                  onLaunch={onLaunch}
                  summary={summary}
                />
              ))}
            {GAMES.slice(range.start, range.end).map((game) => (
              <GameIcon game={game} worldIcon={worldIcon} key={game.id} onLaunch={onLaunch} />
            ))}
          </section>
        ))}
      </div>

      <nav aria-label={t('gameCenter.pagesLabel')} className="gc-dots" data-single={pageCount < 2}>
        {Array.from({ length: pageCount }, (_, index) => (
          <button
            aria-current={index === page ? 'page' : undefined}
            aria-label={t('gameCenter.pageDot', { page: index + 1, total: pageCount })}
            className="gc-dot"
            key={index}
            onClick={() => showPage(index)}
            type="button"
          />
        ))}
      </nav>

      <Dock onLaunch={onLaunch} recent={recent} />
    </div>
  );
}

function GameIcon({
  game,
  onLaunch,
  worldIcon,
}: {
  game: GameEntry;
  worldIcon: string | undefined;
  onLaunch: HomeScreenProps['onLaunch'];
}) {
  const { t } = useTranslation('shell');
  return (
    <button
      className="gc-cell game-tile"
      data-game-id={game.id}
      data-launch-id={launchKey({ kind: 'game', id: game.id })}
      onClick={(event) => onLaunch({ kind: 'game', id: game.id }, event.currentTarget)}
      type="button"
    >
      <AppIcon
        glyph={game.glyph}
        image={game.id === 'limea-world' ? worldIcon : game.icon}
        tint={game.tint}
      />
      <span className="gc-label">{t(game.nameKey)}</span>
    </button>
  );
}

function Dock({ recent, onLaunch }: Pick<HomeScreenProps, 'recent' | 'onLaunch'>) {
  const { t } = useTranslation('shell');
  const recentGames = recent.map(findGame).filter((game): game is GameEntry => Boolean(game));
  return (
    <div className="gc-dock-wrap">
      <nav aria-label={t('gameCenter.dockLabel')} className="gc-dock gc-material">
        <button
          aria-label={t('gameCenter.settings.name')}
          className="gc-dock-item"
          data-launch-id="settings"
          onClick={(event) => onLaunch({ kind: 'settings' }, event.currentTarget)}
          title={t('gameCenter.settings.name')}
          type="button"
        >
          <AppIcon glyph={Settings} size="dock" tint={SETTINGS_TINT} />
        </button>
        {recentGames.length > 0 && (
          <>
            <span aria-hidden="true" className="gc-dock-divider" />
            <span className="sr-only">{t('gameCenter.recentLabel')}</span>
            {recentGames.map((game) => (
              <button
                aria-label={t(game.nameKey)}
                className="gc-dock-item"
                data-launch-id={`dock:${game.id}`}
                key={game.id}
                onClick={(event) => onLaunch({ kind: 'game', id: game.id }, event.currentTarget)}
                title={t(game.nameKey)}
                type="button"
              >
                <AppIcon glyph={game.glyph} image={game.icon} size="dock" tint={game.tint} />
              </button>
            ))}
          </>
        )}
      </nav>
    </div>
  );
}

function Widget({
  id,
  columns,
  summary,
  onLaunch,
}: {
  id: HomeLayout['widgets'][number]['id'];
  columns: number;
  summary: GameHomeSummary | undefined;
  onLaunch: (target: LaunchTarget, origin: HTMLElement) => void;
}) {
  const style = { '--span': columns } as CSSProperties;
  if (id === 'clock') return <ClockWidget style={style} />;
  if (id === 'continue')
    return <ContinueWidget onLaunch={onLaunch} resume={summary?.resume ?? null} style={style} />;
  return <CompanionsWidget style={style} summary={summary} />;
}

function ClockWidget({ style }: { style: CSSProperties }) {
  const { i18n } = useTranslation('shell');
  const now = useNow();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now);
  const date = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric' }).format(now);
  return (
    <article className="gc-widget gc-material gc-widget-clock" style={style}>
      <p className="gc-widget-weekday">{weekday}</p>
      <p className="gc-widget-time">
        <time dateTime={now.toISOString()}>{time}</time>
      </p>
      <p className="gc-widget-date">{date}</p>
    </article>
  );
}

function ContinueWidget({
  style,
  resume,
  onLaunch,
}: {
  style: CSSProperties;
  resume: GameHomeSummary['resume'];
  onLaunch: (target: LaunchTarget, origin: HTMLElement) => void;
}) {
  const { t } = useTranslation('shell');
  const game = resume ? findGame(resume.game) : undefined;
  if (!resume || !game)
    return (
      <article className="gc-widget gc-material gc-widget-continue" style={style}>
        <h2 className="gc-widget-title">{t('gameCenter.widgets.continueTitle')}</h2>
        <div className="gc-widget-empty">
          <Gamepad2 aria-hidden="true" className="gc-widget-empty-icon" strokeWidth={1.5} />
          <div>
            <p className="gc-widget-empty-title">{t('gameCenter.widgets.continueEmpty')}</p>
            <p className="gc-widget-empty-hint">{t('gameCenter.widgets.continueHint')}</p>
          </div>
        </div>
      </article>
    );
  const companions = resume.seatNames.slice(1);
  return (
    <article className="gc-widget gc-material gc-widget-continue" style={style}>
      <h2 className="gc-widget-title">{t('gameCenter.widgets.continueTitle')}</h2>
      <button
        className="gc-continue"
        data-launch-id="continue"
        onClick={(event) =>
          onLaunch({ kind: 'game', id: game.id, resumeMatchId: resume.id }, event.currentTarget)
        }
        type="button"
      >
        <AppIcon glyph={game.glyph} image={game.icon} size="row" tint={game.tint} />
        <span className="gc-continue-body">
          <span className="gc-continue-name">{t(game.nameKey)}</span>
          <span className="gc-continue-meta">
            {t(
              resume.game === 'limea-world'
                ? 'gameCenter.widgets.continueDay'
                : resume.game === 'draw-guess'
                  ? 'gameCenter.widgets.continueRound'
                  : 'gameCenter.widgets.continueGame',
              {
                index: Math.min(resume.roundIndex + 1, resume.roundCount),
                count: resume.roundCount,
              },
            )}
          </span>
          {companions.length > 0 && (
            <span className="gc-continue-meta">
              {t('gameCenter.widgets.continueWith', { names: companions.join('、') })}
            </span>
          )}
        </span>
        <span className="gc-continue-action">
          <Play aria-hidden="true" size={14} />
          {t('gameCenter.widgets.continueAction')}
        </span>
      </button>
    </article>
  );
}

function CompanionsWidget({
  style,
  summary,
}: {
  style: CSSProperties;
  summary: GameHomeSummary | undefined;
}) {
  const { t } = useTranslation('shell');
  const companions = summary?.companions ?? [];
  return (
    <article className="gc-widget gc-material gc-widget-companions" style={style}>
      <h2 className="gc-widget-title">{t('gameCenter.widgets.companionsTitle')}</h2>
      <Users aria-hidden="true" className="gc-widget-corner-icon" strokeWidth={1.5} />
      <div className="gc-companions-empty">
        {companions.length === 0 ? (
          <>
            <div className="gc-companion-slots" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <p className="gc-companions-empty-text">{t('gameCenter.widgets.companionsEmpty')}</p>
          </>
        ) : (
          <>
            <ul className="gc-companion-faces" aria-label={t('gameCenter.widgets.companionsTitle')}>
              {companions.map((companion) => (
                <li
                  key={companion.characterId}
                  title={t('gameCenter.widgets.companionMatches', {
                    name: companion.name,
                    count: companion.matches,
                  })}
                >
                  {companion.avatar ? (
                    <img alt={companion.name} draggable={false} src={companion.avatar} />
                  ) : (
                    <span aria-label={companion.name}>{[...companion.name][0]}</span>
                  )}
                </li>
              ))}
            </ul>
            <p className="gc-companions-empty-text">
              {t('gameCenter.widgets.companionsSummary', { count: summary?.companionCount ?? 0 })}
            </p>
          </>
        )}
      </div>
    </article>
  );
}

function moveIconFocus(event: KeyboardEvent<HTMLElement>, root: HTMLElement | null): void {
  if (!root || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const items = [...root.querySelectorAll<HTMLButtonElement>('.gc-cell')];
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  if (current < 0) return;
  event.preventDefault();
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const next = items[current + (event.key === 'ArrowRight' ? 1 : -1)];
    next?.focus();
    return;
  }
  const origin = items[current]!.getBoundingClientRect();
  const centerX = origin.left + origin.width / 2;
  const below = event.key === 'ArrowDown';
  let best: HTMLButtonElement | undefined;
  let bestScore = Infinity;
  for (const item of items) {
    const rect = item.getBoundingClientRect();
    const dy = below ? rect.top - origin.bottom : origin.top - rect.bottom;
    if (dy < -1 || Math.abs(rect.left - origin.left) > root.clientWidth) continue;
    const score = dy * 4 + Math.abs(rect.left + rect.width / 2 - centerX);
    if (score < bestScore) {
      bestScore = score;
      best = item;
    }
  }
  best?.focus();
}
