import { lazy, Suspense, useMemo } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { AppIcon } from './app-icon';
import type { GameEntry } from './game-registry';
import type { DesktopApi } from '../../../../shared/contracts/app';

export function GameApp({
  game,
  onExit,
  services,
  resumeMatchId,
}: {
  game: GameEntry;
  onExit: () => void;
  services: DesktopApi;
  resumeMatchId?: string | undefined;
}) {
  const Page = useMemo(() => (game.load ? lazy(game.load) : undefined), [game]);
  if (Page)
    return (
      <Suspense fallback={null}>
        <Page onExit={onExit} services={services} {...(resumeMatchId ? { resumeMatchId } : {})} />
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
