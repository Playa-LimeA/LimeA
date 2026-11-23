import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Check, SquareUserRound, UsersRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CharacterAvatar } from '../../components/character-avatar';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';

export interface TeamPerson {
  id: string;
  name: string;
  avatar: string | null;
  cover: string | null;
}
export interface TeamRoom {
  id: string;
  createdAt: number;
  people: TeamPerson[];
}
export interface TeamMessage {
  id: string;
  role: 'member' | 'user';
  text: string;
  at: number;
}
export const assistantId = 'assistant';
export const privateId = (id: string) => `member:${id}`;

export function TeamAvatar({
  people,
  assistant = false,
}: {
  people: TeamPerson[];
  assistant?: boolean;
}) {
  if (assistant)
    return (
      <span className="team-avatar team-avatar-assistant" aria-hidden="true">
        <SquareUserRound />
      </span>
    );
  const group = people.length > 1;
  return (
    <span className={group ? 'team-avatar team-avatar-group' : 'team-avatar'} aria-hidden="true">
      {people.slice(0, 4).map((person) => (
        <CharacterAvatar
          key={person.id}
          src={person.avatar}
          className="team-portrait"
          fallback={<span>{Array.from(person.name)[0]}</span>}
        />
      ))}
    </span>
  );
}

export function TeamPicker({
  people,
  purpose,
  emptyLibrary,
  loadState,
  onRetry,
  onStart,
  onClose,
  onInvite,
}: {
  people: TeamPerson[];
  purpose: 'invite' | 'chat';
  emptyLibrary: boolean;
  loadState: 'loading' | 'ready' | 'failed';
  onRetry: () => void;
  onStart: (selection: TeamPerson[]) => Promise<void> | void;
  onClose: () => void;
  onInvite?: () => void;
}) {
  const { t } = useTranslation('shell');
  const [ids, setIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = people.filter((person) => ids.includes(person.id));
  const inviting = purpose === 'invite';
  async function confirm() {
    setSaving(true);
    setFailed(false);
    try {
      await onStart(selected);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="team-picker">
        <DialogHeader>
          <DialogTitle>
            {t(inviting ? 'chat.team.inviteEmployees' : 'chat.team.newChat')}
          </DialogTitle>
          <DialogDescription>
            {t(inviting ? 'chat.team.inviteHelp' : 'chat.team.pickHelp')}
          </DialogDescription>
        </DialogHeader>
        {people.length ? (
          <div className="team-picker-list">
            {people.map((person) => (
              <label className="team-picker-person" key={person.id}>
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={ids.includes(person.id)}
                  onChange={(event) =>
                    setIds(
                      event.target.checked
                        ? [...ids, person.id]
                        : ids.filter((id) => id !== person.id),
                    )
                  }
                />
                <TeamAvatar people={[person]} />
                <span>{person.name}</span>
                <Check className="team-picker-check" aria-hidden="true" />
              </label>
            ))}
          </div>
        ) : (
          loadState !== 'failed' && (
            <p role="status">
              {t(
                loadState === 'loading'
                  ? 'chat.team.loading'
                  : !inviting
                    ? 'chat.team.noMembers'
                    : emptyLibrary
                      ? 'chat.team.noInstalledCards'
                      : 'chat.team.allJoined',
              )}
            </p>
          )
        )}
        {loadState === 'failed' && (
          <Button variant="outline" onClick={onRetry}>
            {t('chat.team.retry')}
          </Button>
        )}
        {failed && (
          <p role="alert" className="team-company-error">
            {t('chat.team.inviteError')}
          </p>
        )}
        <DialogFooter>
          {inviting && (
            <Button variant="ghost" disabled={saving} onClick={onClose}>
              {t('chat.team.inviteLater')}
            </Button>
          )}
          {!inviting && !people.length && loadState === 'ready' ? (
            <Button onClick={onInvite}>{t('chat.team.inviteEmployees')}</Button>
          ) : (
            <Button
              disabled={loadState !== 'ready' || !selected.length || saving}
              onClick={() => void confirm()}
            >
              {t(
                inviting
                  ? 'chat.team.confirmInvite'
                  : selected.length > 1
                    ? 'chat.team.startGroup'
                    : 'chat.team.start',
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TeamChat({
  name,
  assistant,
  group,
  messages,
  draft,
  onDraft,
  onSend,
  onPick,
  hasMembers,
}: {
  name: string;
  assistant: boolean;
  group: boolean;
  messages: TeamMessage[];
  draft: string;
  onDraft: (value: string) => void;
  onSend: () => void;
  onPick: () => void;
  hasMembers: boolean;
}) {
  const { t, i18n } = useTranslation('shell');
  const composing = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  // A newly selected conversation opens at its latest message. Only this local user's sends append.
  const lastId = messages.at(-1)?.id;
  useLayoutEffect(() => {
    const timeline = end.current?.closest('.team-timeline');
    if (timeline) timeline.scrollTop = timeline.scrollHeight;
  }, [lastId]);
  return (
    <>
      <div className="team-timeline">
        <div className="team-transcript">
          <div className="team-date">
            {messages.length
              ? new Intl.DateTimeFormat(i18n.language, { month: 'long', day: 'numeric' }).format(
                  messages[0]!.at,
                )
              : t('chat.team.today')}
          </div>
          {assistant ? (
            <>
              <p className="team-bubble">{t('chat.team.hello')}</p>
              <div className="team-bubble team-invitation">
                <p>{t(hasMembers ? 'chat.team.invite' : 'chat.team.inviteFirst')}</p>
                <button type="button" onClick={onPick}>
                  <UsersRound aria-hidden="true" />
                  {t(hasMembers ? 'chat.team.choose' : 'chat.team.inviteEmployees')}
                </button>
              </div>
            </>
          ) : (
            group && (
              <p className="team-conversation-start">{t('chat.team.groupStart', { name })}</p>
            )
          )}
          <div role="log" aria-label={t('chat.team.messages')} className="team-message-log">
            {messages.map((message) => (
              <p
                className={message.role === 'user' ? 'team-bubble team-bubble-self' : 'team-bubble'}
                key={message.id}
              >
                {message.text}
              </p>
            ))}
          </div>
          <div ref={end} />
        </div>
      </div>
      <form
        className="team-compose"
        onSubmit={(event) => {
          event.preventDefault();
          if (!composing.current) onSend();
        }}
      >
        <div className="team-compose-box">
          <textarea
            rows={1}
            value={draft}
            aria-label={t('chat.team.messageTo', { name })}
            placeholder={t('chat.team.messageTo', { name })}
            onChange={(event) => onDraft(event.target.value)}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={(event) => {
              if (
                event.key !== 'Enter' ||
                event.shiftKey ||
                composing.current ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              event.preventDefault();
              onSend();
            }}
          />
          <button
            className="team-send"
            type="submit"
            aria-label={t('chat.team.send')}
            title={t('chat.team.send')}
            disabled={!draft.trim()}
          >
            <ArrowUp aria-hidden="true" />
          </button>
        </div>
        <small>{t('chat.team.local')}</small>
      </form>
    </>
  );
}
