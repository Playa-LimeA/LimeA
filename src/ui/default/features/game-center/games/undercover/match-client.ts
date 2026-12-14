import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import {
  GAME_CENTER_ERRORS,
  type GameCenterErrorCode,
  type UndercoverRequest,
} from '../../../../../../shared/contracts/game-center';
import type { Side } from '../../../../../../shared/games/undercover/scoring';
import type {
  UndercoverLogEntry,
  UndercoverMatchView,
  UndercoverRevealView,
} from '../../../../../../shared/games/undercover/view';

const TICK_MS = 500;

export const USER_COLOR = '#e2b04a';
export const SEAT_COLORS = [
  '#f08a6c',
  '#6cc3a0',
  '#a98cf0',
  '#7fb4f0',
  '#e07a9a',
  '#8bbf5b',
  '#d99b52',
];

export type Stage = 'describe' | 'statement' | 'vote' | 'tie' | 'revote';

export interface SeatActor {
  id: string;
  name: string;
  color: string;
  avatar?: string | null;
  /** 角色卡的 3:4 封面，作为立绘显示；没有时画占位剪影。 */
  portrait?: string | null;
  isUser?: boolean;
  model: string;
  voice: string | null;
}

export type Beat =
  | { type: 'deal' }
  | { type: 'thinking'; seat: string; stage: Stage }
  | { type: 'line'; seat: string; stage: Stage; text: string }
  | { type: 'await'; stage: Stage }
  | {
      type: 'tally';
      stage: 'vote' | 'revote';
      votes: Record<string, string | null>;
      counts: Record<string, number>;
    }
  | { type: 'tied'; seats: string[] }
  | { type: 'waiting-votes'; stage: 'vote' | 'revote' }
  | { type: 'out'; seat: string; role: Side }
  | { type: 'none' }
  | { type: 'over'; winner: Side };

export interface PresentedGame {
  round: number;
  stage: Stage;
  alive: string[];
  out: Record<string, { role: Side; round: number }>;
  queue: string[];
  tied: string[];
  voters: string[];
  log: UndercoverLogEntry[];
  beat: Beat;
  userSeat: string;
  userWord: string;
  reveal: UndercoverRevealView | null;
}

export function actionId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

export function errorCode(error: unknown): GameCenterErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (GAME_CENTER_ERRORS as readonly string[]).includes(code)
    ? (code as GameCenterErrorCode)
    : 'game-operation-failed';
}

export function candidatesFor(game: PresentedGame, voter: string): string[] {
  return game.stage === 'revote'
    ? game.tied.filter((id) => id !== voter)
    : game.alive.filter((id) => id !== voter);
}

export type UndercoverAction =
  | { op: 'turn-shown'; turnId: number }
  | { op: 'submit-text'; text: string | null }
  | { op: 'vote'; target: string | null }
  | { op: 'next-game' }
  | { op: 'pause' }
  | { op: 'resume' }
  | { op: 'abandon' };

/**
 * 谁是卧底对局客户端：按 sequence 接收后台视图，进行中每 0.5 秒推进后台计时。
 */
export function useUndercoverMatch(services: DesktopApi, initial: UndercoverMatchView) {
  const [view, setView] = useState(initial);
  const [receivedAt, setReceivedAt] = useState(() => performance.now());
  const [error, setError] = useState<GameCenterErrorCode>();
  const latest = useRef(initial);
  const matchId = initial.id;

  const accept = useCallback((next: UndercoverMatchView) => {
    if (next.id !== latest.current.id || next.sequence < latest.current.sequence) return;
    latest.current = next;
    setView(next);
    setReceivedAt(performance.now());
  }, []);

  useEffect(
    () =>
      services.onGameCenterEvent((event) => {
        if (event.type === 'match' && event.game === 'undercover') accept(event.view);
      }),
    [accept, services],
  );

  const send = useCallback(
    async (
      input: UndercoverRequest,
    ): Promise<{ ok: true } | { ok: false; code: GameCenterErrorCode }> => {
      try {
        const response = await services.gameCenterRequest({
          op: 'game',
          game: 'undercover',
          input,
        });
        if (
          (response.op === 'match' || response.op === 'accepted') &&
          response.game === 'undercover'
        )
          accept(response.view);
        setError(undefined);
        return { ok: true };
      } catch (failure) {
        const code = errorCode(failure);
        setError(code);
        return { ok: false, code };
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

  const act = useCallback(
    (action: UndercoverAction) => {
      switch (action.op) {
        case 'turn-shown':
          return send({ op: 'turn-shown', matchId, turnId: action.turnId });
        case 'submit-text':
          return send({
            op: 'submit-text',
            matchId,
            text: action.text,
            clientActionId: actionId(),
          });
        case 'vote':
          return send({
            op: 'vote',
            matchId,
            target: action.target,
            clientActionId: actionId(),
          });
        case 'next-game':
          return send({ op: 'next-game', matchId, clientActionId: actionId() });
        default:
          return send({ op: action.op, matchId });
      }
    },
    [matchId, send],
  );

  return { view, receivedAt, error, clearError: () => setError(undefined), act, send };
}

/** 后台掌控的用户步骤剩余秒数：收到 turn-shown 启动后平滑插值，暂停时冻结。 */
export function useTurnRemaining(view: UndercoverMatchView, receivedAt: number): number {
  const [, setTick] = useState(0);
  const turn = view.game.userTurn;
  const running = view.status === 'active' && turn !== null && turn.shown;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 250);
    return () => window.clearInterval(timer);
  }, [running]);
  if (!turn) return 0;
  const extra = running ? (performance.now() - receivedAt) / 1000 : 0;
  return Math.max(0, Math.ceil(turn.limit - (turn.elapsed + extra)));
}
