import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterSummary } from '../../../../shared/contracts/character-library';
import {
  actions,
  defaultMember,
  levels,
  type MemberPrefs,
} from '../../../../shared/contracts/moments';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { Select } from '../../components/ui/select';

export function MemberAvatar({ card }: { card: CharacterSummary }) {
  return (
    <CharacterAvatar
      className="mom-avatar"
      src={characterAvatarUrl({ mode: 'custom', avatar: card.avatar })}
      fallback={Array.from(card.name)[0]}
    />
  );
}

export function MomentsMemberList({
  cards,
  members,
  busy,
  respondOnly,
  onChange,
}: {
  cards: CharacterSummary[];
  members: Record<string, MemberPrefs>;
  busy: boolean;
  respondOnly: boolean;
  onChange(id: string, change: Partial<MemberPrefs>): void;
}) {
  const { t } = useTranslation('shell');
  const levelOptions = levels.map((value) => ({ value, label: t(`moments.${value}`) }));
  return (
    <ul className="mom-member-list" aria-label={t('moments.manageMembers')}>
      {cards.map((card) => {
        const pref = members[card.characterId] ?? defaultMember;
        return (
          <li key={card.characterId} className="mom-member-row" data-joined={pref.joined}>
            <button
              type="button"
              className="mom-member-toggle"
              aria-label={t(pref.joined ? 'moments.removeMember' : 'moments.join', {
                name: card.name,
              })}
              aria-pressed={pref.joined}
              disabled={busy}
              onClick={() => onChange(card.characterId, { joined: !pref.joined })}
            >
              <span aria-hidden="true" className="mom-check">
                {pref.joined && <Check />}
              </span>
              <MemberAvatar card={card} />
              <strong>{card.name}</strong>
            </button>
            {pref.joined && (
              <div className="mom-member-controls">
                {actions.map((action) => {
                  const postingPaused = respondOnly && action === 'post';
                  return (
                    <label key={action}>
                      <span>{t(`moments.${action}`)}</span>
                      <Select
                        contentClassName="mom-level-options"
                        disabled={postingPaused || busy}
                        aria-label={t('moments.memberAction', {
                          name: card.name,
                          action: t(`moments.${action}`),
                        })}
                        value={postingPaused ? 'off' : pref[action]}
                        options={levelOptions}
                        onValueChange={(level) => onChange(card.characterId, { [action]: level })}
                      />
                    </label>
                  );
                })}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
