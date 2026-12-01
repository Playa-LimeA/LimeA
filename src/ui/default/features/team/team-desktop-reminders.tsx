import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toast } from 'radix-ui';
import { SquareUserRound, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  BLANK_CHARACTER_ID,
  type CharacterSummary,
} from '../../../../shared/contracts/character-library';
import {
  finishTeamReminderOpen,
  onTeamDesktopReminder,
} from '../../../../renderer/services/team-desktop-reminders';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { loadCompany } from './team-company-store';
import {
  canOpenReminderOwner,
  createReminderNavigation,
  dismissReminder,
  emptyReminderCards,
  receiveReminder,
  type ReminderCard,
} from './team-desktop-reminder-state';
import './team-desktop-reminders.css';

const memberCacheMs = 30_000;

function readingSession(sessionId: string) {
  return [...document.querySelectorAll<HTMLElement>('[data-team-reading-session]')].some(
    (timeline) =>
      timeline.dataset.teamReadingSession === sessionId &&
      !timeline.closest('[hidden], [inert], [aria-hidden="true"]') &&
      timeline.getClientRects().length > 0,
  );
}

type MemberCards = CharacterSummary[];

function ReminderContent({
  loadMembers,
  card,
}: {
  loadMembers: () => Promise<MemberCards>;
  card: ReminderCard;
}) {
  const { t } = useTranslation('shell');
  const { characterId, characterName, preview } = card.reminder;
  const [identity, setIdentity] = useState<{ name: string; avatar: string | null } | null>(null);
  const assistant = characterId === BLANK_CHARACTER_ID;
  useEffect(() => {
    if (assistant) return;
    let active = true;
    void loadMembers()
      .then((cards) => {
        const person = cards.find((item) => item.characterId === characterId);
        if (active && person)
          setIdentity({
            name: person.name,
            avatar: characterAvatarUrl({ mode: 'custom', avatar: person.avatar }),
          });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [assistant, characterId, loadMembers]);
  const name = assistant
    ? t('chat.assistantPage.title')
    : characterName || identity?.name || t('teamDesktopReminder.member');
  return (
    <>
      <CharacterAvatar
        className="team-reminder-avatar"
        src={identity?.avatar ?? null}
        fallback={assistant ? <SquareUserRound size={18} /> : Array.from(name)[0]}
      />
      <div className="team-reminder-copy">
        <Toast.Title>{name}</Toast.Title>
        <Toast.Description>
          {card.count > 1 ? t('teamDesktopReminder.multiple', { count: card.count }) : preview}
        </Toast.Description>
      </div>
    </>
  );
}

export function TeamDesktopReminders({
  services,
  onOpenOwner,
}: {
  services: DesktopApi;
  onOpenOwner(id: string): void;
}) {
  const { t } = useTranslation('shell');
  const [cards, setCards] = useState(emptyReminderCards);
  const [error, setError] = useState<'unavailable' | 'loadFailed' | null>(null);
  const hover = useRef(false);
  const focus = useRef(false);
  // 同一时间只显示一张卡片，但每张新卡都会重新挂载；短时间内共享一次名册读取。
  const members = useRef<{ at: number; promise: Promise<MemberCards> } | null>(null);
  const loadMembers = useCallback(() => {
    const cached = members.current;
    if (cached && Date.now() - cached.at < memberCacheMs) return cached.promise;
    const promise: Promise<MemberCards> = services.characterLibrary({ type: 'list' });
    members.current = { at: Date.now(), promise };
    promise.catch(() => {
      if (members.current?.promise === promise) members.current = null;
    });
    return promise;
  }, [services]);
  const navigation = useMemo(
    () =>
      createReminderNavigation({
        async resolve(reminder) {
          const [company, chats, members] = await Promise.all([
            loadCompany(),
            services.listTeamDirectChats(),
            services.characterLibrary({ type: 'list' }),
          ]);
          if (company === undefined) return 'loadFailed';
          return canOpenReminderOwner(
            reminder.characterId,
            reminder.sessionId,
            company,
            chats,
            members,
          )
            ? 'available'
            : 'unavailable';
        },
        display(reminder, result) {
          if (result === 'available') {
            if (!readingSession(reminder.sessionId)) onOpenOwner(reminder.characterId);
          } else {
            hover.current = false;
            focus.current = false;
            setCards(emptyReminderCards);
            setError(result);
          }
        },
        acknowledge: finishTeamReminderOpen,
      }),
    [onOpenOwner, services],
  );

  useEffect(() => {
    const stop = onTeamDesktopReminder((event) => {
      if (event.type === 'open') {
        setError(null);
        return navigation.open(event.reminder, event.clickId, event.expiresAt);
      }
      if (event.type === 'clear') {
        hover.current = false;
        focus.current = false;
        setCards(emptyReminderCards);
        setError(null);
      } else if (!document.hidden && !readingSession(event.reminder.sessionId)) {
        const interacting = hover.current || focus.current;
        setError(null);
        setCards((previous) => receiveReminder(previous, event.reminder, interacting));
      }
    });
    return () => {
      stop();
      navigation.dispose();
    };
  }, [navigation]);

  const release = () => {
    if (!hover.current && !focus.current)
      setCards((previous) =>
        previous.pending ? { current: previous.pending, pending: null } : previous,
      );
  };
  const card = cards.current;
  if (!card && !error) return null;
  const dismiss = () => {
    hover.current = false;
    focus.current = false;
    if (card) setCards((previous) => dismissReminder(previous, card.reminder.messageId));
    setError(null);
  };
  const label = t('teamDesktopReminder.label');
  return (
    <Toast.Provider duration={6000} label={label}>
      <Toast.Root
        key={card?.reminder.messageId ?? error}
        className="team-reminder-card"
        data-testid="team-reminder-card"
        open
        type="background"
        onOpenChange={(shown) => {
          if (!shown) dismiss();
        }}
        onPointerEnter={() => {
          hover.current = true;
        }}
        onPointerLeave={() => {
          hover.current = false;
          release();
        }}
        onFocusCapture={() => {
          focus.current = true;
        }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            focus.current = false;
            release();
          }
        }}
      >
        {card && <ReminderContent loadMembers={loadMembers} card={card} />}
        {error && (
          <Toast.Description className="team-reminder-error">
            {t(`teamDesktopReminder.${error}`)}
          </Toast.Description>
        )}
        {card && (
          <Toast.Action asChild altText={t('teamDesktopReminder.open')}>
            <button
              className="team-reminder-open"
              data-testid="team-reminder-open"
              type="button"
              onClick={() => navigation.open(card.reminder)}
            >
              {t('teamDesktopReminder.open')}
            </button>
          </Toast.Action>
        )}
        <Toast.Close asChild>
          <button
            type="button"
            className="team-reminder-close"
            data-testid="team-reminder-close"
            aria-label={t('teamDesktopReminder.close')}
          >
            <X size={15} />
          </button>
        </Toast.Close>
      </Toast.Root>
      <Toast.Viewport className="team-reminder-viewport" label={`${label} ({hotkey})`} />
    </Toast.Provider>
  );
}
