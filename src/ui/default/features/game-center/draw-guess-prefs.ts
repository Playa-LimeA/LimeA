import {
  ROUND_SECONDS,
  ROUND_SECONDS_OPTIONS,
  type RoundSecondsOption,
} from '../../../../shared/games/draw-guess/scoring';

const PREFS_KEY = 'limea.gameCenter.drawGuess.prefs';

export interface DrawGuessPrefs {
  roundSeconds: RoundSecondsOption;
  wordBankId: string | null;
}

export const DEFAULT_DRAW_GUESS_PREFS: DrawGuessPrefs = {
  roundSeconds: ROUND_SECONDS,
  wordBankId: null,
};

function isRoundSecondsOption(value: unknown): value is RoundSecondsOption {
  return (ROUND_SECONDS_OPTIONS as readonly unknown[]).includes(value);
}

export function readDrawGuessPrefs(): DrawGuessPrefs {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(PREFS_KEY) ?? 'null',
    ) as Partial<DrawGuessPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_DRAW_GUESS_PREFS };
    const roundSeconds = isRoundSecondsOption(parsed.roundSeconds)
      ? parsed.roundSeconds
      : ROUND_SECONDS;
    const wordBankId =
      typeof parsed.wordBankId === 'string' && parsed.wordBankId.trim().length > 0
        ? parsed.wordBankId.trim()
        : null;
    return { roundSeconds, wordBankId };
  } catch {
    return { ...DEFAULT_DRAW_GUESS_PREFS };
  }
}

export function writeDrawGuessPrefs(prefs: DrawGuessPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 存储不可用时仅在当前会话生效。
  }
}
