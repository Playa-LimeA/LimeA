import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Anchor,
  BookOpen,
  Check,
  Coffee,
  Feather,
  Hammer,
  History,
  MoonStar,
  Music,
  ScrollText,
  Telescope,
  UserRound,
} from 'lucide-react';
import type {
  GameCharacterModels,
  GameCharacterOption,
  GameUserIdentity,
  WerewolfRequest,
} from '../../../../../../shared/contracts/game-center';
import { guestFor, guests } from '../../../../../../shared/games/werewolf/guests';
import type { WerewolfSummary, WerewolfView } from '../../../../../../shared/games/werewolf/view';
import type { GamePageProps } from '../../game-registry';
import wolf from '../../../../assets/game-center/werewolf/icon.svg?url';
import { usePauseOnLeave } from '../use-pause-on-leave';
import { Table } from './table';
import './werewolf.css';

const icons = {
  book: BookOpen,
  feather: Feather,
  hammer: Hammer,
  scope: Telescope,
  coffee: Coffee,
  anchor: Anchor,
  music: Music,
};
type Cast = {
  library: GameCharacterOption[];
  models: GameCharacterModels;
  user: GameUserIdentity;
  records: WerewolfSummary[];
};

function errorKey(error: unknown) {
  switch ((error as { code?: string } | null)?.code) {
    case 'game-character-missing':
      return 'missing';
    case 'game-model-unavailable':
      return 'noModel';
    case 'game-rule':
      return 'badMove';
    default:
      return 'error';
  }
}

export default function Werewolf({ services, resumeMatchId }: GamePageProps) {
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.werewolf' });
  const [cast, setCast] = useState<Cast>();
  const [selection, setSelection] = useState<string[]>([]);
  const [tab, setTab] = useState<'lobby' | 'rules' | 'saves'>('lobby');
  const [view, setView] = useState<WerewolfView>();
  const [error, setError] = useState<ReturnType<typeof errorKey>>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const current = useRef<WerewolfView | undefined>(undefined);
  const active = useRef(true);
  const request = useCallback(
    (input: WerewolfRequest) => services.gameCenterRequest({ op: 'game', game: 'werewolf', input }),
    [services],
  );
  const accept = useCallback((v: WerewolfView) => {
    if (current.current && (current.current.id !== v.id || v.sequence < current.current.sequence))
      return;
    current.current = v;
    setView(v);
  }, []);

  useEffect(() => {
    active.current = true;
    const unsubscribe = services.onGameCenterEvent((event) => {
      if (
        event.type === 'match' &&
        event.game === 'werewolf' &&
        current.current?.id === event.view.id
      )
        accept(event.view);
    });
    return () => {
      active.current = false;
      unsubscribe();
    };
  }, [accept, services]);

  usePauseOnLeave(() => {
    const v = current.current;
    if (v?.status === 'active') void request({ op: 'pause', matchId: v.id }).catch(() => undefined);
  });

  const send = useCallback(
    async (input: WerewolfRequest, leave = false) => {
      setBusy(true);
      setError(undefined);
      try {
        const response = await request(input);
        if (response.op !== 'match' || response.game !== 'werewolf')
          throw new Error('game-invalid-request');
        const v = response.view;
        if (!active.current) {
          if (v.status === 'active') await request({ op: 'pause', matchId: v.id });
          return;
        }
        if (leave) {
          current.current = undefined;
          setView(undefined);
          setTab('lobby');
          setReload((n) => n + 1);
          return;
        }
        accept(v);
      } catch (e) {
        setError(errorKey(e));
      } finally {
        setBusy(false);
      }
    },
    [accept, request],
  );

  useEffect(() => {
    let live = true;
    void Promise.all([
      services.gameCenterRequest({ op: 'list-characters' }),
      services.gameCenterRequest({ op: 'character-models' }),
      services.gameCenterRequest({ op: 'user-identity' }),
      request({ op: 'list-matches' }),
    ])
      .then(([list, models, identity, saved]) => {
        if (!live) return;
        if (
          list.op !== 'list-characters' ||
          models.op !== 'character-models' ||
          identity.op !== 'user-identity' ||
          saved.op !== 'list-matches' ||
          saved.game !== 'werewolf'
        )
          throw new Error('game-invalid-request');
        const library = list.characters;
        const available = [...library, ...guests].map((c) => c.characterId);
        setCast({
          library,
          models,
          user: identity.user,
          records: saved.matches.filter((r) => r.status !== 'abandoned'),
        });
        setSelection((old) =>
          old.length ? old.filter((id) => available.includes(id)) : available.slice(0, 5),
        );
        if (resumeMatchId && !reload) void send({ op: 'resume', matchId: resumeMatchId });
      })
      .catch((e) => {
        if (live) setError(errorKey(e));
      });
    return () => {
      live = false;
    };
  }, [services, request, reload, resumeMatchId, send]);

  function avatar(id: string | undefined) {
    const data = id ? cast?.library.find((c) => c.characterId === id)?.avatar : cast?.user.avatar;
    const guest = guestFor(id);
    const Icon = guest ? icons[guest.icon] : UserRound;
    return (
      <span className="ww-avatar" data-guest={guest?.icon}>
        {data ? <img src={data} alt="" /> : <Icon size={23} strokeWidth={1.6} />}
      </span>
    );
  }

  function modelFor(id: string) {
    if (guestFor(id)) return cast?.models.fallback?.label;
    const assignment = cast?.models.assignments[id];
    return (
      (assignment &&
        cast?.models.profiles
          .find((p) => p.profileId === assignment.profileId)
          ?.models.find((m) => m.offeringId === assignment.offeringId)?.label) ||
      cast?.models.fallback?.label
    );
  }

  function tile(item: { characterId: string; name: string }) {
    const id = item.characterId;
    const guest = guestFor(id);
    const selected = selection.includes(id);
    const model = modelFor(id) ?? t('unavailable');
    return (
      <button
        type="button"
        key={id}
        title={model}
        className="ww-invite"
        aria-pressed={selected}
        disabled={busy || (!selected && selection.length >= 7)}
        onClick={() =>
          setSelection(selected ? selection.filter((s) => s !== id) : [...selection, id])
        }
      >
        {avatar(id)}
        <span>
          <b>{item.name}</b>
          <small>{guest ? t(`job.${guest.icon}`) : model}</small>
        </span>
        <i>{selected && <Check size={14} strokeWidth={3} />}</i>
      </button>
    );
  }
  const n = selection.length;
  const missing = selection.some((id) => !modelFor(id));
  const issue = error && (
    <div className="ww-error" role="alert">
      {t(error)}
    </div>
  );
  return (
    <section className="ww" data-phase={view?.phase}>
      {!cast ? (
        <div className="ww-load">
          {issue || t('loading')}
          {error && (
            <button
              onClick={() => {
                setError(undefined);
                setReload((x) => x + 1);
              }}
            >
              {t('retry')}
            </button>
          )}
        </div>
      ) : view ? (
        <Table view={view} avatar={avatar} send={send} busy={busy} error={issue} />
      ) : (
        <div className="ww-lobby">
          <div className="ww-poster">
            <img src={wolf} alt="" draggable={false} />
            <h2>{t('title')}</h2>
            <p>{t('tagline')}</p>
          </div>
          <div className="ww-panel ww-setup">
            <nav>
              {(['lobby', 'rules', 'saves'] as const).map((name, i) => {
                const Icon = [UserRound, ScrollText, History][i]!;
                return (
                  <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
                    <Icon size={16} />
                    {t(name)}
                  </button>
                );
              })}
            </nav>
            {tab === 'lobby' ? (
              <>
                <div className="ww-legend">
                  <strong>{n < 5 ? t('short', { n: 5 - n }) : t('count', { n: n + 1 })}</strong>
                  {n < 5 ? t('hint') : t('lineup', { n: n - 3 })}
                </div>
                <div className="ww-scroll">
                  {!!cast.library.length && (
                    <>
                      <h3>{t('library')}</h3>
                      <div className="ww-choices">{cast.library.map(tile)}</div>
                    </>
                  )}
                  <h3>{t('guest')}</h3>
                  <div className="ww-choices">{guests.map(tile)}</div>
                </div>
                <footer>
                  {issue ||
                    (missing ? (
                      <p className="ww-error">{t('noModel')}</p>
                    ) : (
                      <p>{n < 5 ? t('hint') : t('cost', { n: 2 * n + 3 })}</p>
                    ))}
                  <button
                    className="ww-primary"
                    data-action="deal"
                    disabled={busy || n < 5 || missing}
                    onClick={() => void send({ op: 'create-match', characterIds: selection })}
                  >
                    <MoonStar size={18} />
                    {t('start')}
                  </button>
                </footer>
              </>
            ) : tab === 'rules' ? (
              <article className="ww-scroll ww-rules">
                {(['wolf', 'seer', 'witch', 'villager'] as const).map((role) => (
                  <p key={role}>
                    <b>{t(`role.${role}`)}</b> {t(`guide.${role}`)}
                  </p>
                ))}
                <hr />
                <p>{t('ruleNight')}</p>
                <p>{t('ruleDay')}</p>
                <p>{t('ruleTie')}</p>
                <p>{t('ruleWin')}</p>
              </article>
            ) : (
              <div className="ww-scroll ww-saves">
                {issue}
                {!cast.records.length && <p>{t('empty')}</p>}
                {cast.records.map((m) => (
                  <button
                    key={m.id}
                    disabled={busy}
                    onClick={() =>
                      void send({
                        op: m.status === 'finished' ? 'get-match' : 'resume',
                        matchId: m.id,
                      })
                    }
                  >
                    <strong>
                      {t('day', { n: m.roundIndex + 1 })} · {t(`status.${m.status}`)}
                    </strong>
                    <small>{new Date(m.updatedAt).toLocaleString()}</small>
                    <span>{m.seatNames.join(' · ')}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
