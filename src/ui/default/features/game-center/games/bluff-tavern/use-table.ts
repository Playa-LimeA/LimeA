import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import {
  GAME_CENTER_ERRORS,
  type BluffTavernRequest,
  type GameCenterErrorCode,
} from '../../../../../../shared/contracts/game-center';
import type { BluffMatchView } from '../../../../../../shared/games/bluff-tavern/view';
import { useGameAudio } from '../../audio/audio-context';
import type { SpeechPlayer } from '../undercover/speech-player';
import { HAND_SIZE, type Card, type TableModel, type TableSeat } from './table-model';

export type RevealStep = 'slam' | 'flip' | 'verdict' | 'officer' | 'result';

export type Beat =
  | { kind: 'deal' }
  | { kind: 'idle' }
  | { kind: 'thinking'; seat: string }
  | { kind: 'landing' }
  | { kind: 'reveal'; step: RevealStep }
  | { kind: 'over' };

export interface Bubble {
  text: string;
  id: number;
}

/** 发牌动画：每张错开 DEAL_STAGGER 毫秒，最后一张再飞 DEAL_FLIGHT 毫秒。 */
export const DEAL_STAGGER = 70;
export const DEAL_FLIGHT = 520;
export const FLIP_STAGGER = 380;
const TICK_MS = 500;
const LANDING_MIN_MS = 1100;
/** 等合成的上限：没回来就取消这句、直接往下走。 */
const SYNTHESIS_WAIT_MS = 8000;
/** 已经出声的一句最多再等这么久（保险上限，正常是读完就走）。 */
const PLAYING_CAP_MS = 15_000;
/** 判定这一步：等反应落地和开始读新的反应台词，合计不超过这么久；正在读的那句照常读完。 */
const VERDICT_BUDGET_MS = 12_000;
/** reveal-shown 发出后后台还停在这次翻牌，就隔这么久重发一次。 */
const REVEAL_RESEND_MS = 3000;

const REVEAL_ORDER: RevealStep[] = ['slam', 'flip', 'verdict', 'officer', 'result'];
const REVEAL_MS: Record<RevealStep, (cards: number) => number> = {
  slam: () => 900,
  flip: (cards) => cards * FLIP_STAGGER + 700,
  verdict: () => 1700,
  officer: () => 1500,
  result: () => 2700,
};

export function dealDuration(holders: number) {
  return holders * HAND_SIZE * DEAL_STAGGER + DEAL_FLIGHT + 200;
}

function actionId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

export function errorCode(error: unknown): GameCenterErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (GAME_CENTER_ERRORS as readonly string[]).includes(code)
    ? (code as GameCenterErrorCode)
    : 'game-operation-failed';
}

const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms));

/** 对局客户端：按 sequence 接收后台视图，进行中每 0.5 秒推进后台计时。 */
export function useBluffMatch(services: DesktopApi, initial: BluffMatchView) {
  const [view, setView] = useState(initial);
  const [receivedAt, setReceivedAt] = useState(() => performance.now());
  const [error, setError] = useState<GameCenterErrorCode>();
  const latest = useRef(initial);
  const matchId = initial.id;

  const accept = useCallback((next: BluffMatchView) => {
    if (next.id !== latest.current.id || next.sequence < latest.current.sequence) return;
    latest.current = next;
    setView(next);
    setReceivedAt(performance.now());
  }, []);

  useEffect(
    () =>
      services.onGameCenterEvent((event) => {
        if (event.type === 'match' && event.game === 'bluff-tavern') accept(event.view);
      }),
    [accept, services],
  );

  const send = useCallback(
    async (input: BluffTavernRequest): Promise<boolean> => {
      try {
        const response = await services.gameCenterRequest({
          op: 'game',
          game: 'bluff-tavern',
          input,
        });
        if (response.op === 'match' && response.game === 'bluff-tavern') accept(response.view);
        setError(undefined);
        return true;
      } catch (failure) {
        setError(errorCode(failure));
        return false;
      }
    },
    [accept, services],
  );

  const active = view.status === 'active';
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void send({ op: 'tick', matchId }), TICK_MS);
    return () => window.clearInterval(timer);
  }, [active, matchId, send]);

  return { view, latest, receivedAt, error, clearError: () => setError(undefined), send };
}

interface Playback {
  /** 这一轮的标识：局序 + 轮序。换轮时重新发牌。 */
  key: string;
  dealt: boolean;
  /** 已经播完的出牌手数。 */
  shown: number;
  /** 正在播的翻牌编号与步骤；done 表示播完等后台推进。 */
  reveal: { id: number; step: RevealStep | 'done' } | null;
}

/**
 * 播放“导演”：后台的视图可能一下子前进好几手，这里按顺序逐手播出牌、
 * 播完再显示用户的操作区（并上报 turn-shown），拍桌后按五步播完翻牌再上报 reveal-shown。
 */
export function useTable(input: {
  services: DesktopApi;
  match: ReturnType<typeof useBluffMatch>;
  seats: TableSeat[];
  speech: SpeechPlayer | null;
}) {
  const { match, seats, speech } = input;
  const { view, send, receivedAt } = match;
  const { game } = view;
  const audio = useGameAudio();
  const roundKey = `${game.index}:${game.round}`;
  const [playback, setPlayback] = useState<Playback>(() => ({
    key: roundKey,
    // 打开或恢复时这一轮已经出过的牌不再重播，翻牌照常重播。
    dealt: true,
    shown: game.pile.length,
    reveal: null,
  }));
  const [bubbles, setBubbles] = useState<Record<string, Bubble>>({});
  const bubbleId = useRef(0);
  const sent = useRef(new Set<string>());

  const lineOf = useCallback(
    (id: number | undefined) =>
      id ? match.latest.current.game.lines.find((line) => line.id === id) : undefined,
    [match.latest],
  );
  const say = useCallback((seat: string, text: string) => {
    bubbleId.current += 1;
    setBubbles((current) => ({ ...current, [seat]: { text, id: bubbleId.current } }));
  }, []);
  /**
   * 朗读一条角色台词，读完才返回；没开朗读时立刻返回。合成 8 秒没回来由播放器取消，
   * 已经出声的再给 15 秒保险上限，到了就停掉这句，不让它拖到下一步里出声。
   */
  const speak = useCallback(
    async (lineId: number | undefined) => {
      if (!speech || !lineId) return;
      let startedAt: number | null = null;
      const run = speech.speak(view.id, lineId, {
        synthesisWaitMs: SYNTHESIS_WAIT_MS,
        onStart: () => {
          startedAt ??= performance.now();
        },
      });
      let settled = false;
      void run.then(() => {
        settled = true;
      });
      const deadline = performance.now() + SYNTHESIS_WAIT_MS + 2000;
      // 合成阶段由播放器自己超时；这里只防它异常地一直不返回。
      while (!settled) {
        await Promise.race([run, wait(250)]);
        if (settled) return;
        const now = performance.now();
        const limit = startedAt === null ? deadline : startedAt + PLAYING_CAP_MS;
        if (now > limit) {
          await speech.stop();
          return;
        }
      }
    },
    [speech, view.id],
  );
  /** 每个播放动作只做一次：后台推新视图、effect 重跑都不会重复出声或重读。 */
  const once = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 换轮：先播发牌。
  const currentKey = playback.key === roundKey ? playback : null;
  useEffect(() => {
    if (playback.key === roundKey) return;
    setBubbles({});
    setPlayback({ key: roundKey, dealt: false, shown: 0, reveal: null });
  }, [playback.key, roundKey]);

  const dealing = !currentKey || !currentKey.dealt;
  const holders = Object.values(game.dealt).filter((count) => count > 0).length;
  useEffect(() => {
    if (!dealing || game.stage === 'settled') return;
    audio.play('deal');
    const timer = window.setTimeout(
      () =>
        setPlayback((current) =>
          current.key === roundKey ? { ...current, dealt: true } : current,
        ),
      dealDuration(holders),
    );
    return () => window.clearTimeout(timer);
  }, [audio, dealing, game.stage, holders, roundKey]);

  // 逐手播出牌。
  const shown = currentKey?.shown ?? 0;
  const landingPlay = !dealing && shown < game.pile.length ? game.pile[shown] : undefined;
  const landingId = landingPlay?.id;
  useEffect(() => {
    if (landingId === undefined) return;
    const key = `land:${roundKey}:${landingId}`;
    if (once.current.has(key)) return;
    const play = match.latest.current.game.pile.find((entry) => entry.id === landingId);
    if (!play) return;
    once.current.add(key);
    const line = lineOf(play.lineId);
    if (line) say(play.seat, line.text);
    audio.play('tally');
    void Promise.all([wait(LANDING_MIN_MS), speak(line?.id)]).then(() => {
      if (!mounted.current) return;
      setPlayback((current) =>
        // 只推进正在播的这一手，迟到的回调不会多跳一手。
        current.key === roundKey && match.latest.current.game.pile[current.shown]?.id === play.id
          ? { ...current, shown: current.shown + 1 }
          : current,
      );
    });
  }, [audio, landingId, lineOf, match.latest, roundKey, say, speak]);

  // 拍桌后的翻牌五步。
  const caughtUp = !dealing && shown >= game.pile.length;
  const revealId = game.stage !== 'turn' && caughtUp ? game.reveal?.id : undefined;
  const revealStep =
    revealId !== undefined && currentKey?.reveal?.id === revealId
      ? currentKey.reveal.step
      : undefined;
  useEffect(() => {
    if (revealId === undefined || game.stage !== 'reveal') return;
    if (currentKey?.reveal?.id === revealId) return;
    setPlayback((current) =>
      current.key === roundKey ? { ...current, reveal: { id: revealId, step: 'slam' } } : current,
    );
  }, [currentKey?.reveal?.id, game.stage, revealId, roundKey]);

  /** 这次翻牌的反应是否都已落地（读最新视图，不作为 effect 依赖，避免中途重跑）。 */
  const reactionsSettled = useCallback(
    (id: number) => {
      const reveal = match.latest.current.game.reveal;
      if (!reveal || reveal.id !== id) return true;
      return Object.values(reveal.reactions).every(
        (item) => item.status === 'done' || item.status === 'dropped',
      );
    },
    [match.latest],
  );

  useEffect(() => {
    if (revealId === undefined || !revealStep || revealStep === 'done') return;
    const key = `reveal:${revealId}:${revealStep}`;
    if (once.current.has(key)) return;
    const reveal = match.latest.current.game.reveal;
    if (!reveal || reveal.id !== revealId) return;
    once.current.add(key);
    const step = revealStep;
    const run = async () => {
      const minimum = wait(REVEAL_MS[step](reveal.cards.length));
      if (step === 'slam') {
        audio.play('tally');
        const line = lineOf(reveal.challengeLineId);
        if (line) say(reveal.challenger, line.text);
        await Promise.all([minimum, speak(line?.id)]);
        return;
      }
      if (step === 'flip') audio.play('reveal');
      if (step === 'verdict') {
        // 先等反应落地，再逐句读；超出预算就不再等、也不再开新的一句，正在读的读完。
        const budgetEnd = performance.now() + VERDICT_BUDGET_MS;
        while (!reactionsSettled(revealId) && performance.now() < budgetEnd) await wait(150);
        const done = new Set<string>();
        for (;;) {
          const latest = match.latest.current.game.reveal;
          const next =
            latest && latest.id === revealId
              ? Object.entries(latest.reactions).find(
                  ([seat, item]) => item.lineId && !done.has(seat),
                )
              : undefined;
          if (!next || performance.now() >= budgetEnd) break;
          const [seat, item] = next;
          done.add(seat);
          const line = lineOf(item.lineId);
          if (!line) continue;
          say(seat, line.text);
          await speak(line.id);
        }
        await minimum;
        return;
      }
      if (step === 'officer') audio.play('drumroll');
      if (step === 'result') {
        audio.play('reveal-hit');
        if (reveal.jailed) audio.play('out-undercover');
      }
      await minimum;
    };
    void run().then(() => {
      if (!mounted.current) return;
      const next = REVEAL_ORDER[REVEAL_ORDER.indexOf(step) + 1] ?? 'done';
      setPlayback((current) =>
        current.reveal?.id === revealId && current.reveal.step === step
          ? { ...current, reveal: { id: revealId, step: next } }
          : current,
      );
    });
  }, [audio, lineOf, match.latest, reactionsSettled, revealId, revealStep, say, speak]);

  // 翻牌播完上报；后台据此开下一轮或进入结算。发送失败或后台还停在这次翻牌上就隔 3 秒重发。
  const active = view.status === 'active';
  const [revealResend, setRevealResend] = useState(0);
  useEffect(() => {
    if (!active || revealStep !== 'done' || revealId === undefined || game.stage !== 'reveal')
      return;
    let cancelled = false;
    void send({ op: 'reveal-shown', matchId: view.id, revealId });
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const latest = match.latest.current;
      if (
        latest.status === 'active' &&
        latest.game.stage === 'reveal' &&
        latest.game.reveal?.id === revealId
      )
        setRevealResend((value) => value + 1);
    }, REVEAL_RESEND_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, game.stage, match.latest, revealId, revealResend, revealStep, send, view.id]);

  // 轮到用户：前面的都播完才显示操作区并上报 turn-shown。
  const turn = game.userTurn;
  const userTurn =
    active && caughtUp && game.stage === 'turn' && turn !== null && game.turnSeat === view.userSeat;
  useEffect(() => {
    if (!userTurn || !turn || turn.shown) return;
    const key = `turn:${turn.id}`;
    if (sent.current.has(key)) return;
    sent.current.add(key);
    audio.play('your-turn');
    void send({ op: 'turn-shown', matchId: view.id, turnId: turn.id });
  }, [audio, send, turn, userTurn, view.id]);

  const beat: Beat = dealing
    ? { kind: 'deal' }
    : landingPlay
      ? { kind: 'landing' }
      : revealStep && revealStep !== 'done'
        ? { kind: 'reveal', step: revealStep }
        : game.stage === 'settled'
          ? { kind: 'over' }
          : game.thinkingSeat
            ? { kind: 'thinking', seat: game.thinkingSeat }
            : { kind: 'idle' };

  // 结束时的音效。
  const overKey = game.stage === 'settled' && caughtUp ? `${game.index}` : null;
  useEffect(() => {
    if (!overKey) return;
    const key = `over:${overKey}`;
    if (sent.current.has(key)) return;
    sent.current.add(key);
    audio.play(match.latest.current.game.winner === view.userSeat ? 'win' : 'lose');
  }, [audio, match.latest, overKey, view.userSeat]);

  const model = useMemo(
    () =>
      project(view, seats, {
        visiblePlays: dealing ? 0 : landingPlay ? shown + 1 : shown,
        landingSeat: landingPlay?.seat,
        revealStep,
      }),
    [dealing, landingPlay, revealStep, seats, shown, view],
  );

  const deadline =
    userTurn && turn?.shown && active
      ? Date.now() + (turn.limit - turn.elapsed) * 1000 - (performance.now() - receivedAt)
      : null;

  const onPlay = useCallback(
    (cards: string[]) => {
      if (!userTurn) return;
      void send({ op: 'play', matchId: view.id, cards, clientActionId: actionId() });
    },
    [send, userTurn, view.id],
  );
  const onChallenge = useCallback(() => {
    if (!userTurn) return;
    void send({ op: 'challenge', matchId: view.id, clientActionId: actionId() });
  }, [send, userTurn, view.id]);
  const onNext = useCallback(() => {
    void send({ op: 'next-game', matchId: view.id, clientActionId: actionId() });
  }, [send, view.id]);

  return {
    model,
    beat,
    bubbles,
    userTurn,
    deadline,
    options: {
      canPlay: userTurn && (turn?.canPlay ?? false),
      canChallenge: userTurn && (turn?.canChallenge ?? false),
    },
    onPlay,
    onChallenge,
    onNext,
  };
}

/**
 * 把后台视图按播放进度投影成牌桌模型：只显示已播出的那几手；罚的结果播到最后一步之前，
 * 受罚的人章数少一个、不显示收押，避免剧透。
 */
function project(
  view: BluffMatchView,
  seats: TableSeat[],
  progress: {
    visiblePlays: number;
    landingSeat: string | undefined;
    revealStep: RevealStep | 'done' | undefined;
  },
): TableModel {
  const { game } = view;
  const { visiblePlays, landingSeat, revealStep } = progress;
  const plays = game.pile.slice(0, visiblePlays);
  const hands: Record<string, Card[]> = {};
  for (const seat of seats) {
    if (seat.id === view.userSeat) {
      hands[seat.id] = game.hand.map((card) => ({ id: card.id, face: card.face }));
      continue;
    }
    const played = plays
      .filter((entry) => entry.seat === seat.id)
      .reduce((sum, entry) => sum + entry.count, 0);
    const count = Math.max(0, (game.dealt[seat.id] ?? 0) - played);
    hands[seat.id] = Array.from({ length: count }, (_, index) => ({
      id: `${seat.id}-${index}`,
      face: null,
    }));
  }
  const reveal = game.reveal;
  const stamps = { ...game.stamps };
  let jailed = [...game.jailed];
  const limits = { ...game.limits };
  // 翻牌还没播到最后一步：受罚的人少一个章、不显示收押。
  const hideOutcome =
    reveal !== null && game.stage === 'reveal' && revealStep !== 'result' && revealStep !== 'done';
  if (reveal && hideOutcome) {
    stamps[reveal.loser] = reveal.stamps - 1;
    if (reveal.jailed) {
      jailed = jailed.filter((id) => id !== reveal.loser);
      delete limits[reveal.loser];
    }
  }
  const caughtUp = visiblePlays >= game.pile.length && !landingSeat;
  return {
    seats,
    gameIndex: game.index,
    gameCount: view.gameCount,
    wild: game.wild,
    target: game.target,
    round: game.round,
    hands,
    pile: plays.map((entry) => ({
      seat: entry.seat,
      cards: Array.from({ length: entry.count }, (_, index) => ({
        id: `p${entry.id}-${index}`,
        face: null,
      })),
    })),
    stamps,
    limits,
    jailed,
    turn: landingSeat ?? game.turnSeat,
    phase:
      game.stage === 'settled' ? 'over' : game.stage === 'reveal' && caughtUp ? 'reveal' : 'turn',
    reveal: reveal
      ? {
          accused: reveal.accused,
          challenger: reveal.challenger,
          cards: reveal.cards,
          truths: reveal.cards.map((card) => card.face === game.target || card.face === game.wild),
          lie: reveal.lie,
          loser: reveal.loser,
          jailed: reveal.jailed,
          stamps: reveal.stamps,
        }
      : null,
    winner: game.winner,
    final: view.status === 'finished',
    totals: view.totals,
  };
}
