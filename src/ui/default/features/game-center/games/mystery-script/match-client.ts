import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import {
  GAME_CENTER_ERRORS,
  type GameCenterErrorCode,
  type GameCenterResponse,
  type MysteryScriptRequest,
} from '../../../../../../shared/contracts/game-center';
import type { MysteryMatchView } from '../../../../../../shared/games/mystery-script/view';

export function actionId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

export function errorCode(error: unknown): GameCenterErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (GAME_CENTER_ERRORS as readonly string[]).includes(code)
    ? (code as GameCenterErrorCode)
    : 'game-operation-failed';
}

const KNOWN_ERRORS = [
  'game-model-unavailable',
  'game-character-missing',
  'game-script-invalid',
  'game-script-needs-newer-app',
  'game-script-busy',
  'game-script-unavailable',
  'game-script-download-failed',
  'game-rule',
  'game-not-active',
] as const;

export function errorText(t: TFunction, code: GameCenterErrorCode): string {
  const known = KNOWN_ERRORS.find((item) => item === code);
  return known
    ? t(`gameCenter.mysteryScript.errors.${known}`)
    : t('gameCenter.mysteryScript.errors.default');
}

export function request(
  services: DesktopApi,
  input: MysteryScriptRequest,
): Promise<GameCenterResponse> {
  return services.gameCenterRequest({ op: 'game', game: 'mystery-script', input });
}

/** 对局客户端：按 sequence 接收后台视图；发送动作并接收回执里的视图。 */
export function useMysteryMatch(services: DesktopApi, initial: MysteryMatchView) {
  const [view, setView] = useState(initial);
  const [error, setError] = useState<GameCenterErrorCode>();
  const [busy, setBusy] = useState(false);
  const latest = useRef(initial);

  const accept = useCallback((next: MysteryMatchView) => {
    if (next.id !== latest.current.id || next.sequence < latest.current.sequence) return;
    latest.current = next;
    setView(next);
  }, []);

  useEffect(
    () =>
      services.onGameCenterEvent((event) => {
        if (event.type === 'match' && event.game === 'mystery-script') accept(event.view);
      }),
    [accept, services],
  );

  const send = useCallback(
    async (input: MysteryScriptRequest): Promise<boolean> => {
      setBusy(true);
      try {
        const response = await request(services, input);
        if (response.op === 'match' && response.game === 'mystery-script') accept(response.view);
        setError(undefined);
        return true;
      } catch (failure) {
        setError(errorCode(failure));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [accept, services],
  );

  return { view, latest, error, busy, send, clearError: () => setError(undefined) };
}
