import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import {
  GAME_CENTER_ERRORS,
  type DrawGuessRequest,
  type GameCenterErrorCode,
} from '../../../../../../shared/contracts/game-center';
import type { MatchView } from '../../../../../../shared/games/draw-guess/view';

const TICK_MS = 500;

export function actionId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

export function errorCode(error: unknown): GameCenterErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (GAME_CENTER_ERRORS as readonly string[]).includes(code)
    ? (code as GameCenterErrorCode)
    : 'game-operation-failed';
}

export type MatchAction =
  | { op: 'choose-word'; choice: number }
  | { op: 'guess'; text: string }
  | { op: 'chat'; text: string }
  | { op: 'set-banter'; banter: 0 | 1 | 2 | 3 }
  | { op: 'pause' }
  | { op: 'resume' }
  | { op: 'abandon' }
  // 接龙模式专用。
  | { op: 'submit-drawing'; step: number }
  | { op: 'turn-shown'; step: number }
  | { op: 'vote'; step: number }
  | { op: 'reveal-step'; at: number };

/**
 * 一局对局的客户端：按序号对齐视图（乱序或重复的推送直接忽略），
 * 进行中每 0.5 秒通知后台推进时间。时间以后台为准，界面只在两次视图之间插值。
 */
export function useMatch(services: DesktopApi, initial: MatchView) {
  const [view, setView] = useState(initial);
  const [receivedAt, setReceivedAt] = useState(() => performance.now());
  const [error, setError] = useState<GameCenterErrorCode>();
  const latest = useRef(initial);
  const matchId = initial.id;

  const accept = useCallback((next: MatchView) => {
    if (next.id !== latest.current.id || next.sequence < latest.current.sequence) return;
    latest.current = next;
    setView(next);
    setReceivedAt(performance.now());
  }, []);

  useEffect(
    () =>
      services.onGameCenterEvent((event) => {
        if (event.type === 'match' && event.game === 'draw-guess') accept(event.view);
      }),
    [accept, services],
  );

  const send = useCallback(
    async (input: DrawGuessRequest) => {
      try {
        const response = await services.gameCenterRequest({
          op: 'game',
          game: 'draw-guess',
          input,
        });
        if (
          (response.op === 'match' || response.op === 'accepted') &&
          response.game === 'draw-guess'
        )
          accept(response.view);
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

  const act = useCallback(
    (action: MatchAction) => {
      switch (action.op) {
        case 'choose-word':
          return send({
            op: 'choose-word',
            matchId,
            choice: action.choice,
            clientActionId: actionId(),
          });
        case 'guess':
          return send({ op: 'guess', matchId, text: action.text, clientActionId: actionId() });
        case 'chat':
          return send({ op: 'chat', matchId, text: action.text, clientActionId: actionId() });
        case 'set-banter':
          return send({ op: 'set-banter', matchId, banter: action.banter });
        case 'submit-drawing':
          return send({
            op: 'submit-drawing',
            matchId,
            step: action.step,
            clientActionId: actionId(),
          });
        case 'turn-shown':
          return send({ op: 'turn-shown', matchId, step: action.step });
        case 'vote':
          return send({ op: 'vote', matchId, step: action.step, clientActionId: actionId() });
        case 'reveal-step':
          return send({ op: 'reveal-step', matchId, at: action.at });
        default:
          return send({ op: action.op, matchId });
      }
    },
    [matchId, send],
  );

  return { view, receivedAt, error, act, send };
}

/** 当前阶段的秒数：后台给的值加上收到之后经过的时间，暂停或等待时不走。 */
export function useElapsed(view: MatchView, receivedAt: number): number {
  const [, setFrame] = useState(0);
  const round = view.round;
  const chain = view.chain;
  const running =
    view.status === 'active' &&
    (chain
      ? chain.limit !== null
      : round !== null && !(round.phase === 'choosing' && round.painter !== view.userSeat));
  useEffect(() => {
    if (!running) return;
    let frame = 0;
    const loop = () => {
      setFrame((value) => value + 1);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [running]);
  const stage = chain ?? round;
  if (!stage) return 0;
  const extra = running ? (performance.now() - receivedAt) / 1000 : 0;
  const value = stage.elapsed + extra;
  return stage.limit === null ? value : Math.min(stage.limit, value);
}
