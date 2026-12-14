import { Check, LoaderCircle, Sparkles, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { GameCenterErrorCode } from '../../../../shared/contracts/game-center';
import {
  ROUND_SECONDS,
  ROUND_SECONDS_OPTIONS,
  type RoundSecondsOption,
} from '../../../../shared/games/draw-guess/scoring';
import type { DrawGuessWordBankSummary } from '../../../../shared/games/draw-guess/view';
import { readDrawGuessPrefs, writeDrawGuessPrefs, type DrawGuessPrefs } from './draw-guess-prefs';
import { errorCode } from './games/draw-guess/match-client';

const BUILTIN_WORD_COUNT = 216;

export function DrawGuessSettingsSection({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  const [prefs, setPrefs] = useState<DrawGuessPrefs>(() => readDrawGuessPrefs());
  const [banks, setBanks] = useState<DrawGuessWordBankSummary[]>();
  const [prompt, setPrompt] = useState('');
  const [generating, setGenerating] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const [error, setError] = useState<GameCenterErrorCode>();

  const updatePrefs = useCallback((updater: (current: DrawGuessPrefs) => DrawGuessPrefs) => {
    setPrefs((current) => {
      const next = updater(current);
      writeDrawGuessPrefs(next);
      return next;
    });
  }, []);

  const loadBanks = useCallback(async () => {
    try {
      const response = await services.gameCenterRequest({
        op: 'game',
        game: 'draw-guess',
        input: { op: 'list-word-banks' },
      });
      if (response.op === 'word-banks' && response.game === 'draw-guess') {
        setBanks(response.banks);
        setPrefs((current) => {
          if (
            current.wordBankId &&
            !response.banks.some((bank) => bank.bankId === current.wordBankId)
          ) {
            const reset: DrawGuessPrefs = { ...current, wordBankId: null };
            writeDrawGuessPrefs(reset);
            return reset;
          }
          return current;
        });
      }
      setError(undefined);
    } catch (failure) {
      setError(errorCode(failure));
    }
  }, [services]);

  useEffect(() => {
    void loadBanks();
  }, [loadBanks]);

  const setDuration = (roundSeconds: RoundSecondsOption) => {
    updatePrefs((current) => ({ ...current, roundSeconds }));
  };

  const selectBank = (wordBankId: string | null) => {
    updatePrefs((current) => ({ ...current, wordBankId }));
  };

  const generate = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || generating) return;
    setGenerating(true);
    setError(undefined);
    try {
      const response = await services.gameCenterRequest({
        op: 'game',
        game: 'draw-guess',
        input: { op: 'generate-word-bank', prompt: trimmed },
      });
      if (response.op === 'word-bank' && response.game === 'draw-guess') {
        setBanks((current) => [
          response.bank,
          ...(current ?? []).filter((item) => item.bankId !== response.bank.bankId),
        ]);
        updatePrefs((current) => ({ ...current, wordBankId: response.bank.bankId }));
        setPrompt('');
      }
    } catch (failure) {
      setError(errorCode(failure));
    } finally {
      setGenerating(false);
    }
  };

  const remove = async (bankId: string) => {
    if (deleting) return;
    setDeleting(bankId);
    setError(undefined);
    try {
      await services.gameCenterRequest({
        op: 'game',
        game: 'draw-guess',
        input: { op: 'delete-word-bank', bankId },
      });
      setBanks((current) => (current ?? []).filter((item) => item.bankId !== bankId));
      updatePrefs((current) =>
        current.wordBankId === bankId ? { ...current, wordBankId: null } : current,
      );
    } catch (failure) {
      setError(errorCode(failure));
    } finally {
      setDeleting(undefined);
    }
  };

  return (
    <>
      <p className="gc-settings-lead">{t('gameCenter.settings.drawGuessLead')}</p>
      {error && (
        <p className="gc-settings-error" role="alert">
          {t(`gameCenter.drawGuess.errors.${error}`)}
        </p>
      )}

      <h3 className="gc-settings-section" id="gc-dg-duration-label">
        {t('gameCenter.settings.drawGuessDuration')}
      </h3>
      <div className="gc-settings-card gc-dg-card">
        <div aria-labelledby="gc-dg-duration-label" className="gc-dg-segments" role="radiogroup">
          {ROUND_SECONDS_OPTIONS.map((seconds) => (
            <button
              aria-checked={prefs.roundSeconds === seconds}
              className="gc-dg-segment"
              key={seconds}
              onClick={() => setDuration(seconds)}
              role="radio"
              type="button"
            >
              {seconds === ROUND_SECONDS
                ? t('gameCenter.drawGuess.secondsDefault', { seconds })
                : t('gameCenter.drawGuess.secondsOption', { seconds })}
            </button>
          ))}
        </div>
        <p className="gc-dg-hint">{t('gameCenter.settings.drawGuessDurationHint')}</p>
      </div>

      <h3 className="gc-settings-section">{t('gameCenter.settings.drawGuessGenerate')}</h3>
      <div className="gc-settings-card gc-dg-card">
        <textarea
          aria-label={t('gameCenter.settings.drawGuessPromptLabel')}
          className="gc-dg-prompt"
          disabled={generating}
          maxLength={300}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder={t('gameCenter.settings.drawGuessPromptPlaceholder')}
          rows={3}
          value={prompt}
        />
        <div className="gc-dg-actions">
          <span className="gc-dg-hint">{t('gameCenter.settings.drawGuessGenerateHint')}</span>
          <button
            className="gc-dg-generate"
            disabled={generating || !prompt.trim()}
            onClick={() => void generate()}
            type="button"
          >
            {generating ? (
              <LoaderCircle aria-hidden="true" className="gc-spin" size={15} />
            ) : (
              <Sparkles aria-hidden="true" size={15} />
            )}
            {generating
              ? t('gameCenter.settings.drawGuessGenerating')
              : t('gameCenter.settings.drawGuessGenerateAction')}
          </button>
        </div>
      </div>

      <h3 className="gc-settings-section" id="gc-dg-banks-label">
        {t('gameCenter.settings.drawGuessBanks')}
      </h3>
      <div
        aria-labelledby="gc-dg-banks-label"
        className="gc-settings-card gc-dg-bank-list"
        role="radiogroup"
      >
        <div className="gc-dg-bank-row" data-selected={prefs.wordBankId === null || undefined}>
          <button
            aria-checked={prefs.wordBankId === null}
            className="gc-dg-bank-pick"
            onClick={() => selectBank(null)}
            role="radio"
            type="button"
          >
            <span className="gc-dg-bank-title">
              {t('gameCenter.drawGuess.builtinWordBank')}
              <span className="gc-dg-bank-count">
                {t('gameCenter.drawGuess.wordCount', { count: BUILTIN_WORD_COUNT })}
              </span>
            </span>
            <span className="gc-dg-bank-prompt">
              {t('gameCenter.settings.drawGuessBuiltinDesc')}
            </span>
          </button>
          {prefs.wordBankId === null && (
            <span className="gc-dg-bank-check" aria-hidden="true">
              <Check size={16} />
            </span>
          )}
        </div>
        {banks === undefined ? (
          <p className="gc-model-empty">{t('gameCenter.settings.loading')}</p>
        ) : (
          banks.map((bank) => {
            const selected = prefs.wordBankId === bank.bankId;
            return (
              <div
                className="gc-dg-bank-row"
                data-selected={selected || undefined}
                key={bank.bankId}
              >
                <button
                  aria-checked={selected}
                  className="gc-dg-bank-pick"
                  onClick={() => selectBank(bank.bankId)}
                  role="radio"
                  type="button"
                >
                  <span className="gc-dg-bank-title">
                    {bank.name}
                    <span className="gc-dg-bank-count">
                      {t('gameCenter.drawGuess.wordCount', { count: bank.wordCount })}
                    </span>
                  </span>
                  <span className="gc-dg-bank-prompt">{bank.prompt}</span>
                </button>
                {selected && (
                  <span className="gc-dg-bank-check" aria-hidden="true">
                    <Check size={16} />
                  </span>
                )}
                <button
                  aria-label={t('gameCenter.settings.drawGuessDeleteBank', { name: bank.name })}
                  className="gc-dg-bank-delete"
                  disabled={deleting === bank.bankId}
                  onClick={() => void remove(bank.bankId)}
                  type="button"
                >
                  <Trash2 aria-hidden="true" size={15} />
                </button>
              </div>
            );
          })
        )}
      </div>
      <p className="gc-settings-footnote">{t('gameCenter.settings.drawGuessNote')}</p>
    </>
  );
}
