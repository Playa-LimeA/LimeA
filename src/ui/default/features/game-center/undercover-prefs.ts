const PREFS_KEY = 'limea.gameCenter.undercover.prefs';

export interface UndercoverPrefs {
  wordBankId: string | null;
}

export const DEFAULT_UNDERCOVER_PREFS: UndercoverPrefs = {
  wordBankId: null,
};

export function readUndercoverPrefs(): UndercoverPrefs {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(PREFS_KEY) ?? 'null',
    ) as Partial<UndercoverPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_UNDERCOVER_PREFS };
    const wordBankId =
      typeof parsed.wordBankId === 'string' && parsed.wordBankId.trim().length > 0
        ? parsed.wordBankId.trim()
        : null;
    return { wordBankId };
  } catch {
    return { ...DEFAULT_UNDERCOVER_PREFS };
  }
}

export function writeUndercoverPrefs(prefs: UndercoverPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 存储不可用时仅在当前会话生效。
  }
}
