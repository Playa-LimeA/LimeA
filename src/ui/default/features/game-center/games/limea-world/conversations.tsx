import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { BriefcaseBusiness, Headset, Lightbulb, Megaphone, Send, UsersRound } from 'lucide-react';
import { staff, type ChatRoom, type Role } from '../../../../../../shared/games/limea-world/world';
import { CharacterAvatar } from '../../../../components/character-avatar';
import { Brand, type Props, useWords } from './panels';
import './conversations.css';

const contacts: ChatRoom[] = ['meeting', ...staff.filter((role) => role !== 'assistant')];
const icons = {
  assistant: Headset,
  product: Lightbulb,
  studio: BriefcaseBusiness,
  growth: Megaphone,
  meeting: UsersRound,
};

function Avatar({ room, photo }: { room: ChatRoom; photo: string | null }) {
  const Icon = icons[room];
  return (
    <CharacterAvatar
      src={photo}
      className={'lw-im-face lw-im-' + room}
      fallback={<Icon size={18} aria-hidden />}
    />
  );
}

export function Chat({ client, w, assistant }: Props & { assistant: boolean }) {
  const t = useWords();
  const [room, setRoom] = useState<ChatRoom>(() =>
    assistant ? 'assistant' : w.task?.room && w.task.room !== 'assistant' ? w.task.room : 'meeting',
  );
  const [drafts, setDrafts] = useState<Partial<Record<ChatRoom, string>>>({});
  const draft = drafts[room] ?? '';
  const composer = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const timeline = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const member = (id: Role | 'meeting' | 'owner') => w.people.find((p) => p.role === id);
  const name = (id: Role | 'meeting' | 'owner') => member(id)?.name || t(id);
  const avatar = (id: Role | 'meeting') => {
    const contact = id === 'meeting' ? id : staff.find((item) => item === id);
    if (!contact) return null;
    const characterId = member(id)?.characterId;
    const card = characterId ? client.cards.find((c) => c.characterId === characterId) : undefined;
    return <Avatar room={contact} photo={card?.avatar || card?.portrait || null} />;
  };
  const person = member(room);
  const meeting = room === 'meeting';
  const participants = t('chatMembers', { n: staff.length });
  const description = meeting
    ? staff.map(name).join(' · ')
    : [person?.name && t(room), person?.model || t('local'), person?.instruction]
        .filter(Boolean)
        .join(' · ');
  const messages = w.messages.concat(w.task?.pendingMessages ?? []);
  const thread = messages.filter((m) => m.room === room);
  const pending = w.task?.room === room ? w.task : null;
  const inputLabel = meeting ? t('chatDiscuss') : t('chatMessageTo', { name: name(room) });
  const canSend = !client.busy && !w.task && !w.closed && !!draft.trim();

  function emptyHint() {
    if (w.closed) return t('chatEmpty');
    if (meeting) return t('chatInvite');
    if (assistant)
      return t('report', {
        ideas: w.projects.filter((p) => p.status === 'idea').length,
        active: w.projects.filter((p) => p.status === 'active').length,
      });
    return t(person?.characterId ? 'chatEmpty' : 'chatLocal');
  }

  function preview(id: ChatRoom) {
    const unsent = !w.closed && room !== id && drafts[id]?.trim();
    if (unsent)
      return (
        <>
          <span className="lw-im-draft">{t('chatDraft')}</span> {unsent}
        </>
      );
    const last = messages.findLast((m) => m.room === id);
    if (last)
      return id === 'meeting'
        ? t('chatPreview', { name: name(last.role), text: last.text })
        : last.text;
    if (id === 'meeting') return participants;
    return member(id)?.name ? t(id) : t('chatPrivate');
  }

  useLayoutEffect(() => {
    if (follow.current && timeline.current)
      timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [room, w.sequence]);
  function submit() {
    if (!canSend || composing.current) return;
    follow.current = true;
    composer.current?.focus();
    void client.act({ kind: 'ask', role: room, text: draft.trim() }).then((ok) => {
      if (ok) setDrafts((prev) => (prev[room] === draft ? { ...prev, [room]: '' } : prev));
    });
  }
  return (
    <div className="lw-conversation">
      {!assistant && (
        <nav className="lw-im-contacts" aria-label={t('chatRooms')}>
          {contacts.map((id) => (
            <button
              key={id}
              data-room={id}
              aria-pressed={room === id}
              onClick={() => {
                if (room === id) return;
                follow.current = true;
                composing.current = false;
                setRoom(id);
              }}
            >
              {avatar(id)}
              <span>
                <b>{name(id)}</b>
                <small>{preview(id)}</small>
              </span>
            </button>
          ))}
        </nav>
      )}
      <section className="lw-im-thread" aria-label={name(room)}>
        <header>
          {!meeting && avatar(room)}
          <div>
            <b>
              {name(room)}
              {meeting && <small>{participants}</small>}
            </b>
            <small title={description}>{description}</small>
          </div>
          {meeting && (
            <div className="lw-im-members">
              {staff.map((id) => (
                <span key={id} title={name(id)}>
                  {avatar(id)}
                </span>
              ))}
            </div>
          )}
        </header>
        <div
          ref={timeline}
          role="log"
          aria-label={name(room)}
          className="lw-im-log"
          onScroll={(event) => {
            const el = event.currentTarget;
            follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 44;
          }}
        >
          {!thread.length && (
            <div className="lw-im-empty">
              {avatar(room)}
              <b>{name(room)}</b>
              <small>{emptyHint()}</small>
            </div>
          )}
          {thread.map((m, index) => (
            <Fragment key={index}>
              {thread[index - 1]?.day !== m.day && (
                <small className="lw-im-day">{t('day', { n: m.day })}</small>
              )}
              <div data-message={m.role} className="lw-im-message">
                {m.role === 'owner' ? <Brand name={w.company} /> : avatar(m.role)}
                <div>
                  <small>{name(m.role)}</small>
                  <p>{m.text}</p>
                </div>
              </div>
            </Fragment>
          ))}
          {pending && (
            <small className="lw-im-status">
              {t(pending.failed ? 'chatInterrupted' : 'chatPending', { name: name(pending.role) })}
            </small>
          )}
        </div>
        {!w.closed && (
          <div className="lw-im-compose">
            <textarea
              key={room}
              ref={composer}
              rows={1}
              aria-label={inputLabel}
              placeholder={inputLabel}
              maxLength={360}
              value={draft}
              onChange={(event) => {
                const value = event.target.value;
                setDrafts((prev) => ({ ...prev, [room]: value }));
              }}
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
                if (!event.repeat) submit();
              }}
            />
            <button data-action="send" disabled={!canSend} onClick={submit}>
              <Send size={15} />
              {t('send')}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
