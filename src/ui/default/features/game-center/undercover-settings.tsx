import { Check, LoaderCircle, Sparkles, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { GameCenterErrorCode } from '../../../../shared/contracts/game-center';
import type { UndercoverWordBankSummary } from '../../../../shared/games/undercover/view';
import { errorCode } from './games/undercover/match-client';
import {
  readUndercoverPrefs,
  writeUndercoverPrefs,
  type UndercoverPrefs,
} from './undercover-prefs';

const BUILTIN_PAIR_COUNT = 160;

export function UndercoverSettingsSection({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  const [prefs, setPrefs] = useState<UndercoverPrefs>(() => readUndercoverPrefs());
  const [banks, setBanks] = useState<UndercoverWordBankSummary[]>();
  const [prompt, setPrompt] = useState('');
  const [generating, setGenerating] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const [error, setError] = useState<GameCenterErrorCode>();

  const updatePrefs = useCallback((updater: (current: UndercoverPrefs) => UndercoverPrefs) => {
    setPrefs((current) => {
      const next = updater(current);
      writeUndercoverPrefs(next);
      return next;
    });
  }, []);

  const loadBanks = useCallback(async () => {
    try {
      const response = await services.gameCenterRequest({
        op: 'game',
        game: 'undercover',
        input: { op: 'list-word-banks' },
      });
      if (response.op === 'word-banks' && response.game === 'undercover') {
        setBanks(response.banks);
        updatePrefs((current) =>
          current.wordBankId && !response.banks.some((bank) => bank.bankId === current.wordBankId)
            ? { ...current, wordBankId: null }
            : current,
        );
      }
      setError(undefined);
    } catch (failure) {
      setError(errorCode(failure));
    }
  }, [services, updatePrefs]);

  useEffect(() => {
    void loadBanks();
  }, [loadBanks]);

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
        game: 'undercover',
        input: { op: 'generate-word-bank', prompt: trimmed },
      });
      if (response.op === 'word-bank' && response.game === 'undercover') {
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
        game: 'undercover',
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
      <p className="gc-settings-lead">{t('gameCenter.settings.undercoverLead')}</p>
      {error && (
        <p className="gc-settings-error" role="alert">
          {error === 'game-word-bank-insufficient'
            ? t('gameCenter.settings.undercoverInsufficient')
            : t(`gameCenter.drawGuess.errors.${error}`)}
        </p>
      )}

      <h3 className="gc-settings-section">{t('gameCenter.settings.undercoverGenerate')}</h3>
      <div className="gc-settings-card gc-dg-card">
        <textarea
          aria-label={t('gameCenter.settings.drawGuessPromptLabel')}
          className="gc-dg-prompt"
          disabled={generating}
          maxLength={300}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder={t('gameCenter.settings.undercoverPromptPlaceholder')}
          rows={3}
          value={prompt}
        />
        <div className="gc-dg-actions">
          <span className="gc-dg-hint">{t('gameCenter.settings.undercoverGenerateHint')}</span>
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
              : t('gameCenter.settings.undercoverGenerateAction')}
          </button>
        </div>
      </div>

      <h3 className="gc-settings-section" id="gc-uc-banks-label">
        {t('gameCenter.settings.drawGuessBanks')}
      </h3>
      <div
        aria-labelledby="gc-uc-banks-label"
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
              {t('gameCenter.undercover.builtinWordBank')}
              <span className="gc-dg-bank-count">
                {t('gameCenter.undercover.pairCount', { count: BUILTIN_PAIR_COUNT })}
              </span>
            </span>
            <span className="gc-dg-bank-prompt">
              {t('gameCenter.settings.undercoverBuiltinDesc')}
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
                      {t('gameCenter.undercover.pairCount', { count: bank.pairCount })}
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
      <p className="gc-settings-footnote">{t('gameCenter.settings.undercoverNote')}</p>
    </>
  );
}
