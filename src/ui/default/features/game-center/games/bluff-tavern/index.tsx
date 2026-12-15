import { Check, Play, Volume2, VolumeX } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  GameCenterErrorCode,
  GameCharacterOption,
  GameUserIdentity,
} from '../../../../../../shared/contracts/game-center';
import {
  estimateCalls,
  GAME_COUNTS,
  MAX_CHARACTERS,
  type GameCount,
} from '../../../../../../shared/games/bluff-tavern/scoring';
import type { BluffMatchView } from '../../../../../../shared/games/bluff-tavern/view';
import { useGameAudio } from '../../audio/audio-context';
import type { GamePageProps } from '../../game-registry';
import { createSpeechPlayer } from '../undercover/speech-player';
import { usePauseOnLeave } from '../use-pause-on-leave';
import { PlayingCard } from './cards';
import { Table } from './table';
import { FACES, type TableSeat } from './table-model';
import { errorCode, useBluffMatch, useTable } from './use-table';
import './bluff-tavern.css';

/**
 * 谎言监狱：开局页 → 对局（后台推送视图，界面按顺序播放）→ 结算。
 *
 * 名称：这款游戏立项时叫“吹牛酒馆”，前端定稿时改名为“谎言监狱”。目录名 bluff-tavern、
 * 样式前缀 bt-、翻译键 bluffTavern 都沿用旧名，不再改；见设计稿开头的名称说明。
 */
const SETUP_KEY = 'limea.gameCenter.bluffTavern.setup';

const KNOWN_ERRORS = [
  'game-model-unavailable',
  'game-character-missing',
  'game-rule',
  'game-not-active',
] as const;

function errorText(t: TFunction, code: GameCenterErrorCode): string {
  const known = KNOWN_ERRORS.find((item) => item === code);
  return known
    ? t(`gameCenter.bluffTavern.errors.${known}`)
    : t('gameCenter.bluffTavern.errors.default');
}

interface Setup {
  selected: string[];
  games: GameCount;
  readAloud: boolean;
}

function readSetup(): Setup {
  try {
    const parsed = JSON.parse(localStorage.getItem(SETUP_KEY) ?? 'null') as Partial<Setup> | null;
    const games = parsed?.games;
    return {
      selected: Array.isArray(parsed?.selected)
        ? parsed.selected
            .filter((id): id is string => typeof id === 'string')
            .slice(0, MAX_CHARACTERS)
        : [],
      games: games && GAME_COUNTS.includes(games) ? games : 1,
      readAloud: parsed?.readAloud !== false,
    };
  } catch {
    return { selected: [], games: 1, readAloud: true };
  }
}

function Lobby({
  characters,
  setup,
  onSetup,
  onStart,
  starting,
  error,
  speechEnabled,
}: {
  characters: GameCharacterOption[] | undefined;
  setup: Setup;
  onSetup: (next: Setup) => void;
  onStart: () => void;
  starting: boolean;
  error: GameCenterErrorCode | undefined;
  speechEnabled: boolean;
}) {
  const { t } = useTranslation();
  const toggle = (id: string) =>
    onSetup({
      ...setup,
      selected: setup.selected.includes(id)
        ? setup.selected.filter((item) => item !== id)
        : setup.selected.length >= MAX_CHARACTERS
          ? setup.selected
          : [...setup.selected, id],
    });
  const estimate = estimateCalls(Math.max(1, setup.selected.length), setup.games);
  const reading = setup.readAloud && speechEnabled;
  return (
    <section className="bt-lobby">
      <div className="bt-lobby-body">
        <div className="bt-lobby-hero">
          <div className="bt-lobby-fan" aria-hidden="true">
            {FACES.map((face, index) => (
              <PlayingCard
                displayWidth={150}
                face={face}
                key={face}
                style={{ '--i': index - (FACES.length - 1) / 2 } as CSSProperties}
              />
            ))}
          </div>
          <div className="bt-lobby-copy">
            <h2>{t('gameCenter.games.bluff-tavern.name')}</h2>
            <ol className="bt-rules">
              <li>{t('gameCenter.bluffTavern.rules.deck')}</li>
              <li>{t('gameCenter.bluffTavern.rules.play')}</li>
              <li>{t('gameCenter.bluffTavern.rules.challenge')}</li>
              <li>{t('gameCenter.bluffTavern.rules.custody')}</li>
            </ol>
          </div>
        </div>
        <div className="bt-lobby-pick">
          <p className="bt-lobby-label">
            {t('gameCenter.bluffTavern.pickCharacters', { max: MAX_CHARACTERS })}
          </p>
          {characters === undefined ? (
            <p className="bt-lobby-note">{t('gameCenter.bluffTavern.loading')}</p>
          ) : characters.length === 0 ? (
            <p className="bt-lobby-note">{t('gameCenter.bluffTavern.noCharacters')}</p>
          ) : (
            <ul className="bt-lobby-cast">
              {characters.map((character) => {
                const chosen = setup.selected.includes(character.characterId);
                const full = !chosen && setup.selected.length >= MAX_CHARACTERS;
                return (
                  <li key={character.characterId}>
                    <button
                      aria-pressed={chosen}
                      className="bt-lobby-chip"
                      data-chosen={chosen ? '' : undefined}
                      disabled={full}
                      onClick={() => toggle(character.characterId)}
                      type="button"
                    >
                      <span className="bt-avatar" style={{ '--size': '32px' } as CSSProperties}>
                        {character.avatar ? (
                          <img alt="" draggable={false} src={character.avatar} />
                        ) : (
                          [...character.name][0]
                        )}
                      </span>
                      <span>{character.name}</span>
                      {chosen ? <Check aria-hidden="true" size={15} strokeWidth={2.6} /> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="bt-lobby-row">
            <span className="bt-lobby-label">{t('gameCenter.bluffTavern.games')}</span>
            <div className="bt-segmented" role="radiogroup">
              {GAME_COUNTS.map((count) => (
                <button
                  aria-checked={setup.games === count}
                  data-chosen={setup.games === count ? '' : undefined}
                  key={count}
                  onClick={() => onSetup({ ...setup, games: count })}
                  role="radio"
                  type="button"
                >
                  {t('gameCenter.bluffTavern.gameCount', { count })}
                </button>
              ))}
            </div>
          </div>
          <div className="bt-lobby-row">
            <span className="bt-lobby-label">{t('gameCenter.bluffTavern.readAloud')}</span>
            <button
              aria-pressed={reading}
              className="bt-lobby-chip"
              data-chosen={reading ? '' : undefined}
              disabled={!speechEnabled}
              onClick={() => onSetup({ ...setup, readAloud: !setup.readAloud })}
              type="button"
            >
              {reading ? (
                <Volume2 aria-hidden="true" size={15} />
              ) : (
                <VolumeX aria-hidden="true" size={15} />
              )}
              {speechEnabled
                ? reading
                  ? t('gameCenter.bluffTavern.readAloudOn')
                  : t('gameCenter.bluffTavern.readAloudOff')
                : t('gameCenter.bluffTavern.speechOff')}
            </button>
          </div>
          <p className="bt-lobby-note">
            {t('gameCenter.bluffTavern.estimate', { min: estimate.min, max: estimate.max })}
          </p>
          {error ? (
            <p className="bt-lobby-error" role="alert">
              {errorText(t, error)}
            </p>
          ) : null}
          <button
            className="bt-play bt-lobby-start"
            disabled={starting || setup.selected.length === 0}
            onClick={onStart}
            type="button"
          >
            {t('gameCenter.bluffTavern.start')}
          </button>
        </div>
      </div>
    </section>
  );
}

function MatchScreen({
  services,
  initial,
  characters,
  user,
  readAloud,
  onLobby,
}: {
  services: GamePageProps['services'];
  initial: BluffMatchView;
  characters: GameCharacterOption[];
  user: GameUserIdentity | undefined;
  readAloud: boolean;
  onLobby: () => void;
}) {
  const { t } = useTranslation();
  const audio = useGameAudio();
  const match = useBluffMatch(services, initial);
  const { view } = match;
  const seats = useMemo<TableSeat[]>(
    () =>
      view.seats.map((seat) => {
        const character = characters.find((item) => item.characterId === seat.characterId);
        const isUser = seat.id === view.userSeat;
        return {
          id: seat.id,
          name: seat.name,
          color: seat.color,
          avatar: isUser ? (user?.avatar ?? null) : (character?.avatar ?? null),
          portrait: isUser ? (user?.portrait ?? null) : (character?.portrait ?? null),
          user: isUser,
        };
      }),
    [characters, user, view.seats, view.userSeat],
  );
  const speech = useMemo(
    () =>
      readAloud
        ? createSpeechPlayer(services, (playing) => audio.duck('speech', playing), 'bluff-tavern')
        : null,
    [audio, readAloud, services],
  );
  useEffect(() => () => void speech?.dispose(), [speech]);
  const table = useTable({ services, match, seats, speech });

  // 离开页面时自动暂停。
  const latest = match.latest;
  usePauseOnLeave(() => {
    if (latest.current.status === 'active')
      void services
        .gameCenterRequest({
          op: 'game',
          game: 'bluff-tavern',
          input: { op: 'pause', matchId: latest.current.id },
        })
        .catch(() => undefined);
  });

  return (
    <>
      <Table
        beat={table.beat}
        bubbles={table.bubbles}
        deadline={table.deadline}
        onChallenge={table.onChallenge}
        onLobby={onLobby}
        onNext={table.onNext}
        onPlay={table.onPlay}
        options={table.options}
        state={table.model}
        userId={view.userSeat}
        userTurn={table.userTurn}
      />
      {match.error ? (
        <p className="bt-toast" role="alert">
          {errorText(t, match.error)}
        </p>
      ) : null}
      {view.status === 'paused' ? (
        <div className="bt-over" role="dialog" aria-label={t('gameCenter.bluffTavern.paused')}>
          <div className="bt-over-sheet">
            <h2>{t('gameCenter.bluffTavern.paused')}</h2>
            <p className="bt-over-eyebrow">{t('gameCenter.bluffTavern.pausedHint')}</p>
            <div className="bt-over-actions">
              <button
                className="bt-play"
                onClick={() => void match.send({ op: 'resume', matchId: view.id })}
                type="button"
              >
                <Play aria-hidden="true" size={16} />
                {t('gameCenter.bluffTavern.resume')}
              </button>
              <button
                className="bt-ghost"
                onClick={() => void match.send({ op: 'abandon', matchId: view.id }).then(onLobby)}
                type="button"
              >
                {t('gameCenter.bluffTavern.abandon')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export default function BluffTavern({ services, resumeMatchId }: GamePageProps) {
  const [characters, setCharacters] = useState<GameCharacterOption[]>();
  const [user, setUser] = useState<GameUserIdentity>();
  const [setup, setSetup] = useState<Setup>(readSetup);
  const [speechEnabled, setSpeechEnabled] = useState(false);
  const [match, setMatch] = useState<BluffMatchView | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<GameCenterErrorCode>();

  useEffect(() => {
    let alive = true;
    void Promise.all([
      services.gameCenterRequest({ op: 'list-characters' }),
      services.gameCenterRequest({ op: 'user-identity' }),
      services.gameCenterRequest({ op: 'speech-voices' }).catch(() => null),
    ])
      .then(([list, identity, voices]) => {
        if (!alive) return;
        const options = list.op === 'list-characters' ? list.characters : [];
        setCharacters(options);
        setSetup((current) => {
          const known = current.selected.filter((id) =>
            options.some((item) => item.characterId === id),
          );
          return {
            ...current,
            selected:
              known.length > 0
                ? known
                : options.slice(0, MAX_CHARACTERS).map((item) => item.characterId),
          };
        });
        if (identity.op === 'user-identity') setUser(identity.user);
        setSpeechEnabled(voices?.op === 'speech-voices' && voices.enabled);
      })
      .catch(() => {
        if (alive) setCharacters([]);
      });
    return () => {
      alive = false;
    };
  }, [services]);

  const ordered = useMemo(
    () => (characters ? [...characters].sort((a, b) => a.name.localeCompare(b.name)) : undefined),
    [characters],
  );

  const resume = useCallback(
    async (matchId: string) => {
      setError(undefined);
      try {
        const response = await services.gameCenterRequest({
          op: 'game',
          game: 'bluff-tavern',
          input: { op: 'resume', matchId },
        });
        if (response.op === 'match' && response.game === 'bluff-tavern') setMatch(response.view);
      } catch (failure) {
        setError(errorCode(failure));
      }
    },
    [services],
  );

  // 从主屏“继续游戏”进入：直接接着那一局。
  const resumed = useRef(false);
  useEffect(() => {
    if (!resumeMatchId || resumed.current) return;
    resumed.current = true;
    void resume(resumeMatchId);
  }, [resume, resumeMatchId]);

  const updateSetup = (next: Setup) => {
    setSetup(next);
    try {
      localStorage.setItem(SETUP_KEY, JSON.stringify(next));
    } catch {
      // 存储不可用时只影响下次的默认设置。
    }
  };

  const start = async () => {
    setStarting(true);
    setError(undefined);
    try {
      const response = await services.gameCenterRequest({
        op: 'game',
        game: 'bluff-tavern',
        input: {
          op: 'create-match',
          characterIds: setup.selected,
          games: setup.games,
          mode: 'cards',
        },
      });
      if (response.op === 'match' && response.game === 'bluff-tavern') setMatch(response.view);
    } catch (failure) {
      setError(errorCode(failure));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="bluff-tavern">
      {match ? (
        <MatchScreen
          characters={characters ?? []}
          initial={match}
          key={match.id}
          onLobby={() => setMatch(null)}
          readAloud={setup.readAloud && speechEnabled}
          services={services}
          user={user}
        />
      ) : (
        <Lobby
          characters={ordered}
          error={error}
          onSetup={updateSetup}
          onStart={() => void start()}
          setup={setup}
          speechEnabled={speechEnabled}
          starting={starting}
        />
      )}
    </div>
  );
}
