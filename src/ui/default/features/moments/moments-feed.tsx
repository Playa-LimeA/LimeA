import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, Settings2, TreePalm, UsersRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import {
  BLANK_CHARACTER_ID,
  type CharacterSummary,
} from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../components/ui/dialog';
import { CharacterAvatar } from '../../components/character-avatar';
import { ProfileCover } from '../profile-covers/profile-cover';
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
  onManageMembers,
  onBack,
  services,
}: {
  cards: CharacterSummary[];
  nickname: string;
  avatarUrl: string | null;
  onSettings(): void;
  onManageMembers(): void;
  onBack(): void;
  services: MomentsClient;
}) {
  const { t } = useTranslation('shell');
  const { state, error, busy, write, loadMore, refresh } = useMoments(services);
  const scroll = useRef<HTMLDivElement>(null);
  const [holdAt, setHoldAt] = useState<string | null>(null);
  useEffect(() => {
    if (state?.enabled === false) onSettings();
  }, [state?.enabled, onSettings]);
  const members = cards.filter(
    (card) => card.characterId !== BLANK_CHARACTER_ID && state?.members[card.characterId]?.joined,
  );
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
          <ScrapbookIcon name="preferences" fallback={Settings2} />
        </button>
      </header>
      <Dialog
        open={
          state?.enabled === true &&
          state.pace !== 'respond-only' &&
          state.characterInteractionEnabled === null
        }
      >
        <DialogContent
          showCloseButton={false}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogTitle>{t('moments.characterInteraction')}</DialogTitle>
          <DialogDescription>{t('moments.characterInteractionIntro')}</DialogDescription>
          {error === 'write' && <p role="alert">{t('moments.writeError')}</p>}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void write({ op: 'character-interaction', enabled: false })}
            >
              {t('moments.characterInteractionLater')}
            </Button>
            <Button
              disabled={busy}
              onClick={() => void write({ op: 'character-interaction', enabled: true })}
            >
              {t('moments.characterInteractionOn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
              <ProfileCover placement="moments" />
              <div className="mom-profile-identity">
                <CharacterAvatar
                  className="mom-avatar mom-profile-avatar"
                  src={avatarUrl}
                  fallback={user.name.slice(0, 1)}
                />
                <div>
                  <h2>{user.name}</h2>
                  <button type="button" onClick={onManageMembers}>
                    <ScrapbookIcon name="characters" fallback={UsersRound} />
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
                members={members}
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
                <ScrapbookIcon name="moments" fallback={TreePalm} />
                <h2>{t('moments.empty')}</h2>
                <p>{t('moments.emptyHint')}</p>
                <Button variant="outline" onClick={onManageMembers}>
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
