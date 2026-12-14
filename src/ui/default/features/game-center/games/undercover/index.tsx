import { Play } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import type {
  GameCenterErrorCode,
  GameCharacterModels,
  GameCharacterOption,
  GameModelInfo,
  GameUserIdentity,
} from '../../../../../../shared/contracts/game-center';
import { mentionsAnswer } from '../../../../../../shared/games/text-match';
import type { Side } from '../../../../../../shared/games/undercover/scoring';
import type {
  UndercoverMatchSummary,
  UndercoverMatchView,
  UndercoverWordBankSummary,
} from '../../../../../../shared/games/undercover/view';
import type { GamePageProps } from '../../game-registry';
import { readUndercoverPrefs, writeUndercoverPrefs } from '../../undercover-prefs';
import { usePauseOnLeave } from '../use-pause-on-leave';
import { ActionBar } from './action-bar';
import { Cast } from './cast';
import { Hud } from './hud';
import { Lobby, MAX_CHARACTERS, type LobbySetup, type SpeechVoices } from './lobby';
import {
  candidatesFor,
  errorCode,
  SEAT_COLORS,
  USER_COLOR,
  useTurnRemaining,
  useUndercoverMatch,
  type Beat,
  type PresentedGame,
  type SeatActor,
  type Stage,
} from './match-client';
import { FinalResults, GameEnd } from './results';
import { undercoverCues, type UndercoverCueState } from '../../audio/audio-cues';
import { useGameAudio, useGameMusic } from '../../audio/audio-context';
import { createSpeechPlayer } from './speech-player';
import { StagePanel } from './stage-panel';
import { WordCard } from './word-card';
import './undercover.css';

/**
 * 谁是卧底：开局页 → 多局真实对局 → 总结算。对局状态和计时全部由后台掌管，
 * 界面按 cursor 顺序展示角色台词与开票结果，轮到用户时上报 turn-shown 开始倒计时。
 */
const SETUP_KEY = 'limea.gameCenter.undercover.setup';

function readSetup(): LobbySetup | undefined {
  const prefs = readUndercoverPrefs();
  try {
    const parsed = JSON.parse(
      localStorage.getItem(SETUP_KEY) ?? 'null',
    ) as Partial<LobbySetup> | null;
    if (!parsed || typeof parsed !== 'object') return undefined;
    const selected = Array.isArray(parsed.selected)
      ? parsed.selected
          .filter((id): id is string => typeof id === 'string')
          .slice(0, MAX_CHARACTERS)
      : [];
    const games = [1, 2, 3, 4].includes(parsed.games as number)
      ? (parsed.games as LobbySetup['games'])
      : 1;
    return {
      selected,
      games,
      readAloud: parsed.readAloud !== false,
      wordBankId: prefs.wordBankId,
    };
  } catch {
    return undefined;
  }
}

function rememberSetup(setup: LobbySetup) {
  writeUndercoverPrefs({ wordBankId: setup.wordBankId });
  try {
    localStorage.setItem(
      SETUP_KEY,
      JSON.stringify({
        selected: setup.selected,
        games: setup.games,
        readAloud: setup.readAloud,
      }),
    );
  } catch {
    // 存储不可用时本次仍按内存里的设置开局。
  }
}

/** 把后台日志按当前回放游标 cursor 投影成舞台展示状态，避免提前剧透出局和结算。 */
function projectMatch(
  view: UndercoverMatchView,
  cursor: number,
  dealing: boolean,
): { presented: PresentedGame; stepSize: number; durationMs: number | undefined } {
  const { game, seats, userSeat } = view;
  const seatIds = seats.map((seat) => seat.id);

  if (dealing && cursor === 0) {
    return {
      presented: {
        round: 0,
        stage: 'describe',
        alive: seatIds,
        out: {},
        queue: seatIds,
        tied: [],
        voters: [],
        log: [],
        beat: { type: 'deal' },
        userSeat,
        userWord: game.userWord,
        reveal: null,
      },
      stepSize: 0,
      durationMs: 1200,
    };
  }

  if (cursor < game.log.length) {
    const out: Record<string, { role: Side; round: number }> = {};
    for (let i = 0; i < cursor; i += 1) {
      const item = game.log[i]!;
      if (item.kind === 'out') out[item.seat] = { role: item.role, round: item.round };
    }
    const alive = seatIds.filter((id) => !(id in out));
    const entry = game.log[cursor]!;
    const round = entry.round;

    const roundTied = (() => {
      for (let i = cursor; i >= 0; i -= 1) {
        const item = game.log[i]!;
        if (item.round !== round) break;
        if (item.kind === 'tied') return item.seats;
      }
      return [] as string[];
    })();

    if (entry.kind === 'describe' || entry.kind === 'statement' || entry.kind === 'tie') {
      const shownLog = game.log.slice(0, cursor + 1);
      const spoken = new Set(
        shownLog
          .filter((item) => item.round === round && item.kind === entry.kind)
          .map((item) => (item.kind === entry.kind ? item.seat : '')),
      );
      const pool = entry.kind === 'tie' ? roundTied : alive;
      const pending = pool.filter((id) => !spoken.has(id));
      const isUser = entry.seat === userSeat;
      const hasText = entry.text !== null && entry.text.length > 0;
      const beat: Beat =
        !isUser && hasText
          ? { type: 'line', seat: entry.seat, stage: entry.kind, text: entry.text! }
          : { type: 'thinking', seat: entry.seat, stage: entry.kind };
      return {
        presented: {
          round,
          stage: entry.kind,
          alive,
          out,
          queue: pending,
          tied: roundTied,
          voters: [],
          log: shownLog,
          beat,
          userSeat,
          userWord: game.userWord,
          reveal: null,
        },
        stepSize: 1,
        durationMs: isUser ? 0 : hasText ? 2500 : 400,
      };
    }

    if (entry.kind === 'vote') {
      let end = cursor + 1;
      while (end < game.log.length && game.log[end]!.kind === 'vote') end += 1;
      const batch = game.log.slice(cursor, end);
      const votes: Record<string, string | null> = {};
      const counts: Record<string, number> = {};
      const voters: string[] = [];
      for (const item of batch) {
        if (item.kind !== 'vote') continue;
        voters.push(item.seat);
        votes[item.seat] = item.target;
        if (item.target) counts[item.target] = (counts[item.target] ?? 0) + 1;
      }
      const voteStage: 'vote' | 'revote' = roundTied.length > 0 ? 'revote' : 'vote';
      return {
        presented: {
          round,
          stage: voteStage,
          alive,
          out,
          queue: [],
          tied: roundTied,
          voters,
          log: game.log.slice(0, end),
          beat: { type: 'tally', stage: voteStage, votes, counts },
          userSeat,
          userWord: game.userWord,
          reveal: null,
        },
        stepSize: end - cursor,
        durationMs: 2800,
      };
    }

    if (entry.kind === 'tied') {
      return {
        presented: {
          round,
          stage: 'vote',
          alive,
          out,
          queue: [],
          tied: entry.seats,
          voters: alive,
          log: game.log.slice(0, cursor + 1),
          beat: { type: 'tied', seats: entry.seats },
          userSeat,
          userWord: game.userWord,
          reveal: null,
        },
        stepSize: 1,
        durationMs: 1200,
      };
    }

    if (entry.kind === 'out') {
      const voteStage: 'vote' | 'revote' = roundTied.length > 0 ? 'revote' : 'vote';
      return {
        presented: {
          round,
          stage: voteStage,
          alive,
          out,
          queue: [],
          tied: roundTied,
          voters: alive,
          log: game.log.slice(0, cursor),
          beat: { type: 'out', seat: entry.seat, role: entry.role },
          userSeat,
          userWord: game.userWord,
          reveal: null,
        },
        stepSize: 1,
        durationMs: 2400,
      };
    }

    // entry.kind === 'none'
    const voteStage: 'vote' | 'revote' = roundTied.length > 0 ? 'revote' : 'vote';
    return {
      presented: {
        round,
        stage: voteStage,
        alive,
        out,
        queue: [],
        tied: roundTied,
        voters: alive,
        log: game.log.slice(0, cursor + 1),
        beat: { type: 'none' },
        userSeat,
        userWord: game.userWord,
        reveal: null,
      },
      stepSize: 1,
      durationMs: 1600,
    };
  }

  // 追平后台实时状态
  const stage: Stage = game.stage === 'settled' ? 'vote' : game.stage;
  let beat: Beat;
  if (game.reveal !== null) {
    beat = { type: 'over', winner: game.reveal.winner };
  } else if (game.userTurn !== null) {
    beat = { type: 'await', stage: game.userTurn.stage };
  } else if (game.thinkingSeat) {
    beat = { type: 'thinking', seat: game.thinkingSeat, stage };
  } else if (stage === 'vote' || stage === 'revote') {
    beat = { type: 'waiting-votes', stage };
  } else {
    beat = { type: 'thinking', seat: game.queue[0] ?? userSeat, stage };
  }

  return {
    presented: {
      round: game.round,
      stage,
      alive: game.alive,
      out: game.out,
      queue: game.queue,
      tied: game.tied,
      voters: game.voters,
      log: game.log,
      beat,
      userSeat,
      userWord: game.userWord,
      reveal: game.reveal,
    },
    stepSize: 0,
    durationMs: undefined,
  };
}

export default function UndercoverGame({ services, resumeMatchId }: GamePageProps) {
  useGameMusic('undercover');
  const [characters, setCharacters] = useState<GameCharacterOption[]>();
  const [model, setModel] = useState<GameModelInfo | null>();
  const [user, setUser] = useState<GameUserIdentity>();
  const [characterModels, setCharacterModels] = useState<GameCharacterModels>();
  const [wordBanks, setWordBanks] = useState<UndercoverWordBankSummary[]>([]);
  const [matches, setMatches] = useState<UndercoverMatchSummary[]>([]);
  const savedSetup = useRef(readSetup());
  const [setup, setSetupState] = useState<LobbySetup>(() => {
    const prefs = readUndercoverPrefs();
    return (
      savedSetup.current ?? {
        selected: [],
        games: 1,
        readAloud: true,
        wordBankId: prefs.wordBankId,
      }
    );
  });
  const setSetup = useCallback((next: LobbySetup) => {
    setSetupState(next);
    rememberSetup(next);
  }, []);
  const [match, setMatch] = useState<UndercoverMatchView>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<GameCenterErrorCode>();
  const [speech, setSpeech] = useState<SpeechVoices>();

  const loadLobby = useCallback(async () => {
    // 音色读不到时只影响朗读，不挡开局。
    void services
      .gameCenterRequest({ op: 'speech-voices' })
      .then((result) => {
        if (result.op === 'speech-voices')
          setSpeech({ enabled: result.enabled, voices: result.voices });
      })
      .catch(() => setSpeech({ enabled: false, voices: {} }));
    const [list, described, saved, identity, assigned, banks] = await Promise.all([
      services.gameCenterRequest({ op: 'list-characters' }),
      services.gameCenterRequest({ op: 'describe-model' }),
      services.gameCenterRequest({
        op: 'game',
        game: 'undercover',
        input: { op: 'list-matches' },
      }),
      services.gameCenterRequest({ op: 'user-identity' }),
      services.gameCenterRequest({ op: 'character-models' }),
      services.gameCenterRequest({
        op: 'game',
        game: 'undercover',
        input: { op: 'list-word-banks' },
      }),
    ]).catch((failure: unknown) => {
      setError(errorCode(failure));
      return [];
    });
    if (list?.op === 'list-characters') {
      setCharacters(list.characters);
      const available = new Set(list.characters.map((item) => item.characterId));
      setSetupState((current) => {
        const kept = current.selected.filter((id) => available.has(id));
        if (kept.length > 0 || savedSetup.current) return { ...current, selected: kept };
        return {
          ...current,
          selected: list.characters.slice(0, 4).map((item) => item.characterId),
        };
      });
    }
    if (described?.op === 'describe-model') setModel(described.model);
    if (saved?.op === 'list-matches' && saved.game === 'undercover') setMatches(saved.matches);
    if (identity?.op === 'user-identity') setUser(identity.user);
    if (assigned?.op === 'character-models') setCharacterModels(assigned);
    if (banks?.op === 'word-banks' && banks.game === 'undercover') {
      const prefs = readUndercoverPrefs();
      setWordBanks(banks.banks);
      const validBankId =
        prefs.wordBankId && banks.banks.some((item) => item.bankId === prefs.wordBankId)
          ? prefs.wordBankId
          : null;
      if (prefs.wordBankId !== validBankId) {
        writeUndercoverPrefs({ wordBankId: validBankId });
      }
      setSetupState((current) => ({ ...current, wordBankId: validBankId }));
    }
  }, [services]);

  useEffect(() => {
    void loadLobby();
  }, [loadLobby]);

  const resume = useCallback(
    async (matchId: string) => {
      setError(undefined);
      try {
        const response = await services.gameCenterRequest({
          op: 'game',
          game: 'undercover',
          input: { op: 'resume', matchId },
        });
        if (response.op === 'match' && response.game === 'undercover') setMatch(response.view);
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

  const start = async () => {
    rememberSetup(setup);
    setStarting(true);
    setError(undefined);
    try {
      const response = await services.gameCenterRequest({
        op: 'game',
        game: 'undercover',
        input: {
          op: 'create-match',
          characterIds: setup.selected,
          games: setup.games,
          ...(setup.wordBankId ? { wordBankId: setup.wordBankId } : {}),
        },
      });
      if (response.op === 'match' && response.game === 'undercover') setMatch(response.view);
    } catch (failure) {
      setError(errorCode(failure));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="undercover">
      {match ? (
        <Match
          characters={characters ?? []}
          initial={match}
          key={match.id}
          onLobby={() => {
            setMatch(undefined);
            void loadLobby();
          }}
          readAloud={setup.readAloud && speech?.enabled === true}
          services={services}
          user={user}
          voices={speech?.voices ?? {}}
        />
      ) : (
        <Lobby
          characterModels={characterModels}
          characters={characters}
          error={error}
          matches={matches}
          model={model}
          onResume={(id) => void resume(id)}
          onSetup={setSetup}
          onStart={() => void start()}
          setup={setup}
          speech={speech}
          starting={starting}
          user={user}
          wordBanks={wordBanks}
        />
      )}
    </div>
  );
}

function Match({
  services,
  initial,
  characters,
  user,
  onLobby,
  readAloud,
  voices,
}: {
  services: DesktopApi;
  initial: UndercoverMatchView;
  characters: GameCharacterOption[];
  user: GameUserIdentity | undefined;
  onLobby: () => void;
  readAloud: boolean;
  voices: Record<string, string | null>;
}) {
  const { t } = useTranslation('shell');
  const { view, receivedAt, error, act } = useUndercoverMatch(services, initial);
  const remaining = useTurnRemaining(view, receivedAt);
  const [selected, setSelected] = useState<string | null>(null);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [submitting, setSubmitting] = useState(false);
  const [showFinal, setShowFinal] = useState(false);

  // 重开已暂停对局时从当前 log.length 起步，不重播旧台词；新局从 0 开始并播发牌。
  const [playback, setPlayback] = useState(() => ({
    gameIndex: initial.game.index,
    cursor: initial.game.log.length,
    dealing: initial.game.log.length === 0,
  }));

  // 进入下一局时重置回放游标并播发牌。
  useEffect(() => {
    if (view.game.index !== playback.gameIndex) {
      setPlayback({ gameIndex: view.game.index, cursor: 0, dealing: true });
      setSelected(null);
    }
  }, [playback.gameIndex, view.game.index]);

  const seats: SeatActor[] = useMemo(() => {
    let charIndex = 0;
    return view.seats.map((seat) => {
      const character = characters.find((item) => item.characterId === seat.characterId);
      return {
        id: seat.id,
        name: seat.name,
        color:
          seat.kind === 'user'
            ? USER_COLOR
            : (SEAT_COLORS[charIndex++ % SEAT_COLORS.length] ?? seat.color),
        avatar: seat.kind === 'user' ? (user?.avatar ?? null) : (character?.avatar ?? null),
        portrait: seat.kind === 'user' ? (user?.portrait ?? null) : (character?.portrait ?? null),
        isUser: seat.kind === 'user',
        model: seat.modelLabel ?? '',
        voice: seat.characterId ? (voices[seat.characterId] ?? null) : null,
      };
    });
  }, [characters, user, view.seats, voices]);

  const effectiveCursor = playback.gameIndex === view.game.index ? playback.cursor : 0;
  const effectiveDealing = playback.gameIndex === view.game.index ? playback.dealing : true;
  const { presented, stepSize, durationMs } = useMemo(
    () => projectMatch(view, effectiveCursor, effectiveDealing),
    [view, effectiveCursor, effectiveDealing],
  );

  // 朗读：轮到一句有音色的角色台词时，读完再往下走；读不出来就按原来的停留时间。
  const audio = useGameAudio();
  const player = useMemo(
    () => createSpeechPlayer(services, (playing) => audio.duck('speech', playing)),
    [audio, services],
  );
  useEffect(() => () => void player.dispose(), [player]);
  const [unread, setUnread] = useState<ReadonlySet<number>>(() => new Set());
  const lineEntry = presented.beat.type === 'line' ? view.game.log[effectiveCursor] : undefined;
  const lineSeat = lineEntry && 'seat' in lineEntry ? lineEntry.seat : undefined;
  const voiced =
    readAloud &&
    lineEntry !== undefined &&
    seats.find((seat) => seat.id === lineSeat)?.voice != null;
  const speakingEntry = voiced ? lineEntry.id : undefined;

  // 自动推进回放游标（仅对局进行中或已结算时推进，暂停时不推进）。
  const canAdvance = view.status === 'active' || view.status === 'finished';
  useEffect(() => {
    if (view.status !== 'active') void player.stop();
  }, [player, view.status]);
  useEffect(() => {
    if (!canAdvance || speakingEntry === undefined) return;
    let cancelled = false;
    const startedAt = performance.now();
    const step = () =>
      setPlayback((current) =>
        current.gameIndex !== view.game.index || current.cursor !== effectiveCursor
          ? current
          : { ...current, cursor: Math.min(view.game.log.length, current.cursor + stepSize) },
      );
    void player.speak(view.id, speakingEntry).then((result) => {
      if (cancelled || result === 'stopped') return;
      if (result === 'played') {
        window.setTimeout(() => !cancelled && step(), 400);
        return;
      }
      setUnread((current) => new Set(current).add(speakingEntry));
      const rest = Math.max(0, (durationMs ?? 2500) - (performance.now() - startedAt));
      window.setTimeout(() => !cancelled && step(), rest / speed);
    });
    return () => {
      cancelled = true;
    };
    // 只在换到下一句台词时重新发起朗读。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speakingEntry, canAdvance]);
  useEffect(() => {
    if (!canAdvance || durationMs === undefined || speakingEntry !== undefined) return;
    const delay = durationMs === 0 ? 0 : Math.round(durationMs / speed);
    const timer = window.setTimeout(() => {
      setPlayback((current) => {
        if (current.gameIndex !== view.game.index) return current;
        if (current.dealing && current.cursor === 0) return { ...current, dealing: false };
        return { ...current, cursor: Math.min(view.game.log.length, current.cursor + stepSize) };
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [
    canAdvance,
    durationMs,
    speakingEntry,
    speed,
    stepSize,
    view.game.index,
    view.game.log.length,
    effectiveCursor,
    effectiveDealing,
  ]);

  // 回放追平后台且轮到用户时，上报一次 turn-shown 让后台开始本步倒计时。
  const sentTurnShown = useRef(new Set<number>());
  const caughtUp = !effectiveDealing && effectiveCursor >= view.game.log.length;
  useEffect(() => {
    const turn = view.game.userTurn;
    if (view.status !== 'active' || !caughtUp || !turn || turn.shown) return;
    if (sentTurnShown.current.has(turn.id)) return;
    sentTurnShown.current.add(turn.id);
    void act({ op: 'turn-shown', turnId: turn.id });
  }, [act, caughtUp, view.game.userTurn, view.status]);

  // 离开页面时自动暂停。
  const latest = useRef(view);
  latest.current = view;
  usePauseOnLeave(() => {
    if (latest.current.status === 'active')
      void services
        .gameCenterRequest({
          op: 'game',
          game: 'undercover',
          input: { op: 'pause', matchId: latest.current.id },
        })
        .catch(() => undefined);
  });

  // 音效：拿上一帧和这一帧比较，只对新出现的时刻出声；挂载后的第一帧只记录。
  const cuePrev = useRef<UndercoverCueState | undefined>(undefined);
  const userTurnLive =
    view.status === 'active' && caughtUp && view.game.userTurn !== null ? view.game.userTurn : null;
  const cueBeat = presented.beat;
  const cueState: UndercoverCueState = {
    beatKey: `${view.game.index}:${effectiveDealing ? 'deal' : effectiveCursor}:${cueBeat.type}`,
    beat: cueBeat.type,
    ...(cueBeat.type === 'out' ? { outRole: cueBeat.role } : {}),
    ...(cueBeat.type === 'over' && presented.reveal
      ? {
          userWon: presented.reveal.roles[view.userSeat]?.role === presented.reveal.winner,
        }
      : {}),
    stage: presented.stage,
    turnId: userTurnLive?.shown ? userTurnLive.id : null,
    remaining: userTurnLive?.shown ? remaining : null,
  };
  const cueKey = JSON.stringify(cueState);
  useEffect(() => {
    const next = JSON.parse(cueKey) as UndercoverCueState;
    for (const cue of undercoverCues(cuePrev.current, next)) audio.play(cue);
    cuePrev.current = next;
  }, [audio, cueKey]);

  // 暂停时压低背景音乐；离开对局页时撤销。
  const paused = view.status === 'paused';
  useEffect(() => {
    audio.duck('paused', paused);
    return () => audio.duck('paused', false);
  }, [audio, paused]);

  const stageView = useMemo(() => {
    const beat = presented.beat;
    const out: Record<string, { role: Side }> = { ...presented.out };
    if (beat.type === 'out') out[beat.seat] = { role: beat.role };
    const voting = beat.type === 'await' && (beat.stage === 'vote' || beat.stage === 'revote');
    return {
      out,
      voting,
      selectable: voting ? candidatesFor(presented, view.userSeat) : [],
      speaking: beat.type === 'line' ? beat.seat : undefined,
      thinking: beat.type === 'thinking' ? beat.seat : undefined,
      bubble:
        beat.type === 'line'
          ? {
              seat: beat.seat,
              text: beat.text,
              muted: lineEntry !== undefined && unread.has(lineEntry.id),
            }
          : undefined,
      tally: beat.type === 'tally' ? { votes: beat.votes, counts: beat.counts } : undefined,
      tied: presented.stage === 'tie' || presented.stage === 'revote' ? presented.tied : [],
    };
  }, [lineEntry, presented, unread, view.userSeat]);

  if (view.status === 'abandoned') {
    return (
      <section className="uc-final">
        <div className="uc-sheet">
          <h2>{t('gameCenter.undercover.abandoned')}</h2>
          <button className="uc-primary" onClick={onLobby} type="button">
            {t('gameCenter.undercover.backToLobby')}
          </button>
        </div>
      </section>
    );
  }

  if (showFinal && view.status === 'finished') {
    return (
      <FinalResults games={view.gameCount} onAgain={onLobby} seats={seats} totals={view.totals} />
    );
  }

  const beat = presented.beat;
  const banner =
    beat.type === 'deal' ? (
      <span className="uc-banner" key="deal">
        <strong>{t('gameCenter.undercover.status.deal')}</strong>
      </span>
    ) : beat.type === 'none' ? (
      <span className="uc-banner" key={`none-${presented.round}`}>
        <strong>{t('gameCenter.undercover.log.none')}</strong>
      </span>
    ) : beat.type === 'out' ? (
      <span className="uc-banner" data-role={beat.role} key={`out-${beat.seat}`}>
        <span>{seats.find((seat) => seat.id === beat.seat)?.name}</span>
        <strong>{t('gameCenter.undercover.outBanner')}</strong>
      </span>
    ) : undefined;

  const onSkipLine = () => {
    void player.stop();
    setPlayback((current) => {
      if (current.gameIndex !== view.game.index) return current;
      if (current.dealing && current.cursor === 0) return { ...current, dealing: false };
      return {
        ...current,
        cursor: Math.min(view.game.log.length, current.cursor + Math.max(1, stepSize)),
      };
    });
  };

  const onText = async (text: string | null): Promise<'own-word' | 'empty' | undefined> => {
    if (text !== null) {
      const trimmed = text.trim();
      if (!trimmed) return 'empty';
      if (mentionsAnswer(trimmed, view.game.userWord)) return 'own-word';
    }
    setSubmitting(true);
    try {
      const res = await act({ op: 'submit-text', text });
      if (res.ok === false && res.code === 'game-own-word') return 'own-word';
      return undefined;
    } finally {
      setSubmitting(false);
    }
  };

  const onVote = async (target: string | null) => {
    setSubmitting(true);
    setSelected(null);
    try {
      await act({ op: 'vote', target });
    } finally {
      setSubmitting(false);
    }
  };

  const onNext = () => {
    if (view.game.index + 1 >= view.gameCount) {
      setShowFinal(true);
    } else {
      void act({ op: 'next-game' });
    }
  };

  return (
    <>
      <div className="uc-play">
        <Hud
          game={presented}
          gameIndex={view.game.index}
          games={view.gameCount}
          readAloud={readAloud}
          seats={seats}
        />
        <div className="uc-stage">
          <StagePanel game={presented} seats={seats} />
          <div className="uc-banner-slot" aria-live="polite">
            {banner}
          </div>
          <Cast
            alive={presented.alive}
            bubble={stageView.bubble}
            dealing={beat.type === 'deal'}
            onSelect={(seat) => setSelected((current) => (current === seat ? null : seat))}
            out={stageView.out}
            revealed={beat.type === 'over' && presented.reveal ? presented.reveal.roles : undefined}
            seats={seats}
            selectable={stageView.selectable}
            selected={stageView.voting ? selected : undefined}
            speaking={stageView.speaking}
            tally={stageView.tally}
            thinking={stageView.thinking}
            tied={stageView.tied}
          />
        </div>
        <div className="uc-bottom">
          <WordCard word={view.game.userWord} />
          <ActionBar
            game={presented}
            onSkipLine={onSkipLine}
            onSpeed={setSpeed}
            onText={onText}
            onVote={onVote}
            remaining={remaining}
            seats={seats}
            selected={selected}
            speed={speed}
            submitting={submitting}
          />
        </div>
      </div>
      {error && error !== 'game-own-word' && (
        <p className="uc-toast" role="alert">
          {t(`gameCenter.drawGuess.errors.${error}`)}
        </p>
      )}
      {beat.type === 'over' && presented.reveal && (
        <GameEnd
          alive={presented.alive}
          count={view.gameCount}
          index={view.game.index}
          key={view.game.index}
          onNext={onNext}
          reveal={presented.reveal}
          seats={seats}
        />
      )}
      {view.status === 'paused' && (
        <div className="uc-overlay" role="dialog" aria-label={t('gameCenter.undercover.paused')}>
          <div className="uc-sheet uc-paused-sheet">
            <h2>{t('gameCenter.undercover.paused')}</h2>
            <p className="uc-setup-note">{t('gameCenter.undercover.pausedHint')}</p>
            <div className="uc-paused-actions">
              <button
                className="uc-ghost"
                onClick={() => void act({ op: 'abandon' }).then(onLobby)}
                type="button"
              >
                {t('gameCenter.undercover.abandon')}
              </button>
              <button
                className="uc-primary"
                onClick={() => void act({ op: 'resume' })}
                type="button"
              >
                <Play aria-hidden="true" size={16} />
                {t('gameCenter.undercover.resume')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
