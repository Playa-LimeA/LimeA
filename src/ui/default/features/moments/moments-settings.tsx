import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { ArrowLeft, ArrowRight, Plus, SlidersHorizontal, UsersRound } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BLANK_CHARACTER_ID,
  type CharacterSummary,
} from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';
import { interactionModes } from '../../../../shared/contracts/moments';
import { MemberAvatar, MomentsMemberList } from './moments-member-list';
import { useMoments, type MomentsClient } from './use-moments';
import './moments.css';

export function MomentsSettings({
  cards,
  managingMembers,
  onManageMembersChange,
  onOpenFeed,
  onManageCards,
  services,
}: {
  cards: CharacterSummary[];
  managingMembers: boolean;
  onManageMembersChange(open: boolean): void;
  onOpenFeed(): void;
  onManageCards(): void;
  services: MomentsClient;
}) {
  const { t } = useTranslation('shell');
  const { state, error, busy, write, refresh } = useMoments(services);
  const eligible = cards.filter((card) => card.characterId !== BLANK_CHARACTER_ID);
  const joined = eligible.filter((card) => state?.members[card.characterId]?.joined);
  const respondOnly = state?.pace === 'respond-only';
  const enableId = useId();
  const interactionId = useId();
  const pageRef = useRef<HTMLElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const wasManaging = useRef(false);
  useLayoutEffect(() => {
    if (managingMembers) {
      pageRef.current?.scrollTo(0, 0);
      backRef.current?.focus({ preventScroll: true });
    } else if (wasManaging.current) {
      addRef.current?.focus();
    }
    wasManaging.current = managingMembers;
  }, [managingMembers]);

  return (
    <section
      className={`settings-page moments-settings${managingMembers ? ' mom-member-manager' : ''}`}
      ref={pageRef}
    >
      {managingMembers && (
        <Button
          ref={backRef}
          className="mom-members-back"
          variant="ghost"
          size="sm"
          onClick={() => onManageMembersChange(false)}
        >
          <ArrowLeft aria-hidden="true" />
          {t('moments.backToSettings')}
        </Button>
      )}
      <header className="mom-settings-header">
        <div>
          <h1>{t(managingMembers ? 'moments.manageMembers' : 'chat.moments')}</h1>
          <p>
            {managingMembers
              ? t(respondOnly ? 'moments.respondOnlyMembersHint' : 'moments.membersHint')
              : t('moments.hint')}
          </p>
        </div>
        {managingMembers && state && (
          <span className="mom-member-count">
            {t('moments.memberCount', { count: joined.length })}
          </span>
        )}
        {!managingMembers && state?.enabled && (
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
      {state &&
        managingMembers &&
        (eligible.length ? (
          <MomentsMemberList
            cards={eligible}
            members={state.members}
            respondOnly={respondOnly}
            busy={busy}
            onChange={(characterId, change) => void write({ op: 'member', characterId, change })}
          />
        ) : (
          <div className="mom-empty mom-members-empty">
            <ScrapbookIcon name="characters" fallback={UsersRound} aria-hidden="true" />
            <p>{t('moments.noCards')}</p>
            <Button variant="outline" onClick={onManageCards}>
              {t('moments.manageCards')}
            </Button>
          </div>
        ))}
      {state && !managingMembers && (
        <>
          <div className="mom-config">
            <div className="mom-config-row">
              <label htmlFor={enableId}>
                <strong>{t('moments.enable')}</strong>
              </label>
              <Switch
                id={enableId}
                checked={state.enabled}
                disabled={busy}
                onCheckedChange={(enabled) => void write({ op: 'enable', enabled })}
              />
            </div>
            <div className="mom-config-row">
              <div className="mom-mode-description">
                <label htmlFor={interactionId}>
                  <strong>{t('moments.characterInteraction')}</strong>
                </label>
                {respondOnly ? <p>{t('moments.characterInteractionRespondOnlyHint')}</p> : null}
              </div>
              <Switch
                id={interactionId}
                checked={state.characterInteractionEnabled === true}
                disabled={busy || (respondOnly && state.characterInteractionEnabled !== true)}
                onCheckedChange={(enabled) => void write({ op: 'character-interaction', enabled })}
              />
            </div>
            <div className="mom-config-row">
              <div className="mom-mode-description">
                <strong>
                  <ScrapbookIcon name="preferences" fallback={SlidersHorizontal} />
                  {t('moments.pace')}
                </strong>
                <p>{t(respondOnly ? 'moments.respondOnlyHint' : 'moments.paceHint')}</p>
              </div>
              <div className="mom-segments" role="group" aria-label={t('moments.pace')}>
                {interactionModes.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={state.pace === mode}
                    disabled={busy}
                    onClick={() => void write({ op: 'pace', pace: mode })}
                  >
                    {t(`moments.${mode}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="mom-member-heading">
            <div className="mom-roster-title">
              <h2>
                <ScrapbookIcon name="characters" fallback={UsersRound} aria-hidden="true" />
                {t('moments.members')}
              </h2>
              <span className="mom-member-count">
                {t('moments.memberCount', { count: joined.length })}
              </span>
            </div>
            <Button
              ref={addRef}
              variant="outline"
              size="sm"
              onClick={() => onManageMembersChange(true)}
            >
              <ScrapbookIcon name="add-user" fallback={Plus} aria-hidden="true" />
              {t('moments.addMembers')}
            </Button>
          </div>
          {joined.length ? (
            <ul className="mom-member-roster" aria-label={t('moments.members')}>
              {joined.map((card) => (
                <li key={card.characterId}>
                  <MemberAvatar card={card} />
                  <span>{card.name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mom-roster-empty">{t('moments.noMembers')}</p>
          )}
        </>
      )}
      {!state && !error && <p role="status">{t('moments.loading')}</p>}
    </section>
  );
}
