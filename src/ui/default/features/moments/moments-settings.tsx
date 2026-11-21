import { ArrowRight, Check, SlidersHorizontal, UsersRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  BLANK_CHARACTER_ID,
  type CharacterSummary,
} from '../../../../shared/contracts/character-library';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';
import {
  actions,
  defaultMember,
  levels,
  paces,
  type Level,
} from '../../../../shared/contracts/moments';
import { useMoments, type MomentsClient } from './use-moments';
import './moments.css';

export function MomentsSettings({
  cards,
  onOpenFeed,
  onManageCards,
  services,
}: {
  cards: CharacterSummary[];
  onOpenFeed(): void;
  onManageCards(): void;
  services: MomentsClient;
}) {
  const { t } = useTranslation('shell');
  const { state, error, busy, write, refresh } = useMoments(services);
  const eligible = cards.filter((card) => card.characterId !== BLANK_CHARACTER_ID);
  const joined = eligible.filter((card) => state?.members[card.characterId]?.joined);
  return (
    <section className="settings-page moments-settings">
      <header className="mom-settings-header">
        <div>
          <h1>{t('chat.moments')}</h1>
          <p>{t('moments.hint')}</p>
        </div>
        {state?.enabled && (
          <Button variant="outline" onClick={onOpenFeed}>
            {t('moments.openFeed')}
            <ArrowRight />
          </Button>
        )}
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
      {state ? (
        <>
          <div className="mom-config">
            <div className="mom-config-row">
              <label htmlFor="mom-enable">
                <strong>{t('moments.enable')}</strong>
              </label>
              <Switch
                id="mom-enable"
                checked={state.enabled}
                disabled={busy}
                onCheckedChange={(enabled) => void write({ op: 'enable', enabled })}
              />
            </div>
            <div className="mom-config-row">
              <div>
                <strong>
                  <SlidersHorizontal />
                  {t('moments.pace')}
                </strong>
                <p>{t('moments.paceHint')}</p>
              </div>
              <div className="mom-segments" role="group" aria-label={t('moments.pace')}>
                {paces.map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={state.pace === p}
                    disabled={busy}
                    onClick={() => void write({ op: 'pace', pace: p })}
                  >
                    {t(`moments.${p}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="mom-member-heading">
            <div>
              <h2>
                <UsersRound />
                {t('moments.members')}
              </h2>
              <p>{t('moments.membersHint')}</p>
            </div>
            <span>{t('moments.memberCount', { count: joined.length })}</span>
          </div>
          <div className="mom-member-list">
            {eligible.map((card) => {
              const pref = state.members[card.characterId] ?? defaultMember;
              return (
                <div key={card.characterId} className="mom-member-row" data-joined={pref.joined}>
                  <button
                    type="button"
                    className="mom-member-toggle"
                    aria-label={t('moments.join', { name: card.name })}
                    aria-pressed={pref.joined}
                    disabled={busy}
                    onClick={() =>
                      void write({
                        op: 'member',
                        characterId: card.characterId,
                        change: { joined: !pref.joined },
                      })
                    }
                  >
                    <span className="mom-check">{pref.joined && <Check />}</span>
                    <CharacterAvatar
                      className="mom-avatar"
                      src={characterAvatarUrl({ mode: 'custom', avatar: card.avatar })}
                      fallback={card.name.slice(0, 1)}
                    />
                    <strong>{card.name}</strong>
                  </button>
                  <div className="mom-member-controls">
                    {actions.map((action) => (
                      <label key={action}>
                        <span>{t(`moments.${action}`)}</span>
                        <select
                          disabled={!pref.joined || busy}
                          aria-label={t('moments.memberAction', {
                            name: card.name,
                            action: t(`moments.${action}`),
                          })}
                          value={pref[action]}
                          onChange={(event) =>
                            void write({
                              op: 'member',
                              characterId: card.characterId,
                              change: { [action]: event.currentTarget.value as Level },
                            })
                          }
                        >
                          {levels.map((level) => (
                            <option key={level} value={level}>
                              {t(`moments.${level}`)}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
            {!eligible.length && (
              <div className="mom-empty">
                <UsersRound />
                <p>{t('moments.noCards')}</p>
                <Button variant="outline" onClick={onManageCards}>
                  {t('moments.manageCards')}
                </Button>
              </div>
            )}
          </div>
        </>
      ) : (
        !error && <p role="status">{t('moments.loading')}</p>
      )}
    </section>
  );
}
