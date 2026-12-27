import {
  ArrowLeft,
  Eye,
  FlaskConical,
  LockKeyhole,
  MoonStar,
  Pause,
  Play,
  Send,
  Sun,
  Users,
  UserRound,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  WerewolfDecision,
  WerewolfRequest,
} from '../../../../../../shared/contracts/game-center';
import type { PublicEvent, Turn, WerewolfView } from '../../../../../../shared/games/werewolf/view';

type Props = {
  view: WerewolfView;
  avatar: (id: string | undefined) => ReactNode;
  send: (input: WerewolfRequest, leave?: boolean) => Promise<void>;
  busy: boolean;
  error: ReactNode;
};

function Controls({
  turn,
  act,
  busy,
  name,
  text,
  setText,
}: {
  turn: Turn;
  act: (choice: WerewolfDecision) => void;
  busy: boolean;
  name: (n: number) => string;
  text: string;
  setText: (text: string) => void;
}) {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.werewolf' });
  const { kind } = turn;
  if (kind === 'ready' || kind === 'dusk')
    return (
      <button
        className="ww-primary"
        data-action="next"
        disabled={busy}
        onClick={() => act({ kind: 'next' })}
      >
        <MoonStar size={18} />
        {t(kind === 'ready' ? 'begin' : 'next')}
      </button>
    );
  if (kind === 'speech' || kind === 'defense')
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && text.trim()) act({ kind: 'say', text: text.trim() });
        }}
      >
        <input
          aria-label={t(kind)}
          value={text}
          maxLength={200}
          placeholder={t(kind)}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="ww-primary" disabled={busy || !text.trim()}>
          <Send size={15} />
          {t('say')}
        </button>
        <button type="button" disabled={busy} onClick={() => act({ kind: 'skip' })}>
          {t('skip')}
        </button>
      </form>
    );
  return (
    <>
      <strong>{t(`choose.${kind}`)}</strong>
      <div className="ww-actions">
        {turn.save && (
          <button className="ww-save" disabled={busy} onClick={() => act({ kind: 'save' })}>
            {t('save', { n: turn.save })}
          </button>
        )}
        {turn.targets.map((n) => (
          <button
            key={n}
            data-target={n}
            title={name(n)}
            disabled={busy}
            className={kind === 'potion' ? 'ww-poison' : ''}
            onClick={() => act({ kind: 'select', target: n })}
          >
            {t(kind === 'potion' ? 'kill' : 'seat', { n })}
          </button>
        ))}
        {(kind === 'vote' || kind === 'revote' || kind === 'potion') && (
          <button data-action="skip" disabled={busy} onClick={() => act({ kind: 'skip' })}>
            {t(kind === 'potion' ? 'pass' : 'abstain')}
          </button>
        )}
      </div>
    </>
  );
}

export function Table({ view: v, avatar, send, busy, error }: Props) {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.werewolf' });
  const [confirm, setConfirm] = useState(false);
  const [draft, setDraft] = useState<{ turnId: number; text: string }>();
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const el = log.current!;
    const observer = new ResizeObserver(() => {
      if (following.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = log.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [v.log.length, v.phase]);

  const { id: matchId, seats, turn, day, phase, role, winner } = v;
  const active = v.status === 'active';
  const night = phase === 'night' || phase === 'ready';
  const partner = seats.find((s) => s.seat !== 1 && s.role === 'wolf');
  const RoleIcon = { wolf: MoonStar, seer: Eye, witch: FlaskConical, villager: UserRound }[role];
  const name = (n: number) => '#' + n + ' ' + seats[n - 1]!.name;
  const names = (numbers: number[]) => numbers.map((n) => t('seat', { n })).join(' · ');
  function entry(event: PublicEvent) {
    switch (event.kind) {
      case 'dawn':
        return (
          <div className="ww-dawn">
            <Sun size={16} />
            {t('day', { n: event.day })} ·{' '}
            {event.seats.length ? t('dawn', { names: names(event.seats) }) : t('safe')}
          </div>
        );
      case 'speech':
      case 'defense':
        return (
          <div className="ww-line" data-self={event.seat === 1}>
            {avatar(seats[event.seat - 1]!.characterId)}
            <div>
              <b>
                {name(event.seat)} {event.kind === 'defense' && t('phase.defense')}
              </b>
              <p>{event.text || <em>{t('silent')}</em>}</p>
            </div>
          </div>
        );
      case 'vote':
      case 'revote':
        return (
          <div className="ww-ballot">
            <b>{t(event.kind === 'vote' ? 'votes' : 'reVotes')}</b>
            {event.votes.map(({ seat, target }) => (
              <span key={seat}>
                #{seat} → {target ? '#' + target : t('abstain')}
              </span>
            ))}
          </div>
        );
      case 'tie':
        return <p className="ww-result">{t('tie', { names: names(event.seats) })}</p>;
      case 'exile':
        return (
          <p className="ww-result">
            {event.target ? t('exile', { name: name(event.target) }) : t('none')}
          </p>
        );
    }
  }

  function act(decision: WerewolfDecision) {
    if (!turn || busy) return;
    following.current = true;
    void send({
      op: 'act',
      decision,
      turnId: turn.id,
      matchId,
      clientActionId: crypto.randomUUID(),
    });
  }
  const leave = () => void send({ op: active ? 'pause' : 'get-match', matchId }, true);
  const won = winner === (role === 'wolf' ? 'wolves' : 'village');
  return (
    <div className="ww-table">
      <header>
        <button disabled={busy} onClick={leave}>
          <ArrowLeft size={16} />
          {t('return')}
        </button>
        <strong>
          {night ? <MoonStar size={19} /> : <Sun size={19} />}
          {t(night ? 'night' : 'day', { n: day })} · {t(`phase.${phase}`)}
        </strong>
        <small>
          {v.modelCalls === null
            ? t('alive', { n: seats.filter((s) => s.alive).length })
            : t('calls', { n: v.modelCalls })}
        </small>
        {active && (
          <button
            disabled={busy}
            data-action="pause"
            onClick={() => void send({ op: 'pause', matchId })}
          >
            <Pause size={15} />
            {t('pause')}
          </button>
        )}
      </header>
      <aside className="ww-panel ww-secret ww-scroll">
        <div className="ww-badge">
          <LockKeyhole size={13} />
          {t('private')}
        </div>
        <div className="ww-seal">
          <RoleIcon size={38} strokeWidth={1.45} />
        </div>
        <h2>{t(`role.${role}`)}</h2>
        <p>{t(`guide.${role}`)}</p>
        {role === 'wolf' && partner && (
          <strong>{t('partner', { name: name(partner.seat) })}</strong>
        )}
        {v.potions && (
          <div className="ww-bottles">
            <span data-used={!v.potions.cure}>{t('cure')}</span>
            <span data-used={!v.potions.poison}>{t('poison')}</span>
          </div>
        )}
        {!!v.clues.length && (
          <ol>
            {v.clues.toReversed().map((c, i) => (
              <li key={i}>
                <small>{t('night', { n: c.day })}</small>
                {t(`clue.${c.kind}`, { n: c.target })}
              </li>
            ))}
          </ol>
        )}
        {!!v.fallbacks && <p className="ww-error">{t('fallbacks', { n: v.fallbacks })}</p>}
      </aside>
      <div className="ww-panel ww-room">
        <div className="ww-seats">
          {seats.map((s) => (
            <div
              key={s.seat}
              data-out={!s.alive}
              data-speaking={s.seat === v.speaker}
              title={name(s.seat)}
            >
              {avatar(s.characterId)}
              <b>
                #{s.seat} {s.seat === 1 ? t('me') : s.name}
              </b>
              <small>
                {s.role ? t(`role.${s.role}`) : ''} {!s.alive && t('out')}
              </small>
            </div>
          ))}
        </div>
        <div
          className="ww-scroll ww-log"
          ref={log}
          onScroll={(e) => {
            const el = e.currentTarget;
            following.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 36;
          }}
        >
          {phase === 'ready' && (
            <div className="ww-intro">
              <Users size={34} strokeWidth={1.4} />
              <b>{t('lineup', { n: seats.length - 4 })}</b>
              {t('ready')}
            </div>
          )}
          {v.log.map((item, i) => (
            <div key={i}>{entry(item)}</div>
          ))}
          {phase === 'night' && (
            <div className="ww-intro">
              <MoonStar size={32} />
              {t('night', { n: day })} · {t('phase.night')}
            </div>
          )}
        </div>
        <footer className="ww-controls" data-turn={turn?.kind}>
          {error}
          {winner ? (
            <>
              <b className="ww-winner">
                {t(`win.${winner}`)} · {t(won ? 'victory' : 'defeat')}
              </b>
              <button className="ww-primary" onClick={leave} disabled={busy}>
                {t('again')}
              </button>
            </>
          ) : !active ? (
            confirm ? (
              <>
                <strong>{t('confirm')}</strong>
                <div className="ww-actions">
                  <button disabled={busy} onClick={() => setConfirm(false)}>
                    {t('cancel')}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => void send({ op: 'abandon', matchId }, true)}
                  >
                    {t('abandon')}
                  </button>
                </div>
              </>
            ) : (
              <div className="ww-actions">
                <button
                  className="ww-primary"
                  data-action="resume"
                  disabled={busy}
                  onClick={() => void send({ op: 'resume', matchId })}
                >
                  <Play size={16} />
                  {t('resume')}
                </button>
                <button onClick={() => setConfirm(true)}>{t('abandon')}</button>
              </div>
            )
          ) : (
            <>
              {!seats[0]!.alive && <small>{t('watch')}</small>}
              {turn ? (
                <Controls
                  key={turn.id}
                  turn={turn}
                  act={act}
                  busy={busy}
                  name={name}
                  text={draft?.turnId === turn.id ? draft.text : ''}
                  setText={(text) => setDraft({ turnId: turn.id, text })}
                />
              ) : (
                <span role="status">
                  {v.speaker
                    ? t('thinking', { name: name(v.speaker) })
                    : t(night ? 'waiting' : 'voting')}
                </span>
              )}
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
