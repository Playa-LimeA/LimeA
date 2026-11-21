import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, Settings2, TreePalm, UsersRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterSummary } from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { CharacterAvatar } from '../../components/character-avatar';
import defaultCover from '../../assets/profile-cover.webp';
import { readCover } from '../settings/profile-cover';
import { MomentComposer } from './moment-composer';
import { MomentCard } from './moment-card';
import { userId } from '../../../../shared/contracts/moments';
import { useMoments, type MomentsClient } from './use-moments';
import './moments.css';

export function MomentsFeed({
  cards,
  nickname,
  avatarUrl,
  onSettings,
  onBack,
  services,
}: {
  cards: CharacterSummary[];
  nickname: string;
  avatarUrl: string | null;
  onSettings(): void;
  onBack(): void;
  services: MomentsClient;
}) {
  const { t } = useTranslation('shell');
  const { state, error, busy, write, loadMore, refresh } = useMoments(services);
  const scroll = useRef<HTMLDivElement>(null);
  const [holdAt, setHoldAt] = useState<string | null>(null);
  const [cover, setCover] = useState(() => readCover() ?? defaultCover);
  useEffect(() => {
    if (state?.enabled === false) onSettings();
  }, [state?.enabled, onSettings]);
  const members = cards.filter((card) => state?.members[card.characterId]?.joined);
  const user = { id: userId, name: nickname || t('moments.user') };
  const hiddenPosts = holdAt
    ? Math.max(0, state?.posts.findIndex((post) => post.id === holdAt) ?? 0)
    : 0;
  function reveal() {
    setHoldAt(null);
    scroll.current?.scrollTo({ top: 0, behavior: 'instant' });
  }
  return (
    <section className="mom-feed workspace-single-surface">
      <header className="mom-topbar">
        <div>
          <button
            type="button"
            className="mom-icon"
            onClick={onBack}
            title={t('moments.back')}
            aria-label={t('moments.back')}
          >
            <ArrowLeft />
          </button>
          <h1>{t('chat.moments')}</h1>
        </div>
        <button
          type="button"
          className="mom-icon"
          onClick={onSettings}
          title={t('moments.settings')}
          aria-label={t('moments.settings')}
        >
          <Settings2 />
        </button>
      </header>
      {error && (
        <p role="alert">
          {t(error === 'read' ? 'moments.readError' : 'moments.writeError')}
          {error === 'read' && (
            <Button variant="ghost" onClick={() => void refresh()}>
              {t('moments.retry')}
            </Button>
          )}
        </p>
      )}
      {state?.enabled ? (
        <div
          className="mom-scroll"
          ref={scroll}
          onScroll={(e) => {
            if (e.currentTarget.scrollTop < 45) setHoldAt(null);
            else if (e.currentTarget.scrollTop > 180 && !holdAt)
              setHoldAt(state.posts[0]?.id ?? null);
          }}
        >
          <div className="mom-column">
            <div className="mom-profile">
              <img
                className="mom-cover"
                alt=""
                src={cover}
                onError={() => setCover(defaultCover)}
              />
              <div className="mom-profile-identity">
                <CharacterAvatar
                  className="mom-avatar mom-profile-avatar"
                  src={avatarUrl}
                  fallback={user.name.slice(0, 1)}
                />
                <div>
                  <h2>{user.name}</h2>
                  <button type="button" onClick={onSettings}>
                    <UsersRound />
                    {t('moments.circleCount', { count: members.length })}
                  </button>
                </div>
              </div>
            </div>
            <MomentComposer
              members={members}
              busy={busy}
              onPublish={async (id, text, mentions) => {
                const result = await write({ op: 'post', id, text, mentions });
                if (result) reveal();
                return result;
              }}
            />
            <div className="mom-feed-heading">
              <h2>{t('moments.feed')}</h2>
              {state.status !== 'ready' && (
                <span role="status">
                  {t(state.status === 'no-model' ? 'moments.noModel' : 'moments.modelFailed')}
                </span>
              )}
            </div>
            {hiddenPosts > 0 && (
              <button className="mom-new" onClick={reveal}>
                <ArrowUp />
                {t('moments.newPosts', { count: hiddenPosts })}
              </button>
            )}
            {state.posts.slice(hiddenPosts).map((post) => (
              <MomentCard
                key={post.id}
                post={post}
                user={user}
                cards={cards}
                avatarUrl={avatarUrl}
                busy={busy}
                write={write}
              />
            ))}
            {state.nextBefore && (
              <Button variant="outline" disabled={busy} onClick={() => void loadMore()}>
                {t('moments.loadMore')}
              </Button>
            )}
            {!state.posts.length && (
              <div className="mom-empty">
                <TreePalm />
                <h2>{t('moments.empty')}</h2>
                <p>{t('moments.emptyHint')}</p>
                <Button variant="outline" onClick={onSettings}>
                  {t('moments.manage')}
                </Button>
              </div>
            )}
          </div>
        </div>
      ) : (
        !error && (
          <p role="status" className="mom-empty">
            {t('moments.loading')}
          </p>
        )
      )}
    </section>
  );
}
