import { FastForward, Send, SkipForward } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PresentedGame, SeatActor, Stage } from './match-client';

const MAX_LENGTH: Record<Stage, number> = {
  describe: 30,
  statement: 40,
  tie: 30,
  vote: 30,
  revote: 30,
};

export interface ActionBarProps {
  game: PresentedGame;
  seats: readonly SeatActor[];
  selected: string | null;
  speed: 1 | 2;
  /** 后台掌控的剩余秒数。 */
  remaining: number;
  submitting: boolean;
  onSpeed: (speed: 1 | 2) => void;
  onText: (text: string | null) => Promise<'own-word' | 'empty' | undefined>;
  onVote: (target: string | null) => Promise<void>;
  /** 跳过当前这句停留，直接进入下一步。 */
  onSkipLine: () => void;
}

/** 底部操作条：轮到你时输入或投票，其余时间显示谁在做什么。 */
export function ActionBar({
  game,
  seats,
  selected,
  speed,
  remaining,
  submitting,
  onSpeed,
  onText,
  onVote,
  onSkipLine,
}: ActionBarProps) {
  const { t } = useTranslation('shell');
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<'own-word' | 'empty' | undefined>();
  const beat = game.beat;
  const awaiting = beat.type === 'await';
  const voting = awaiting && (beat.stage === 'vote' || beat.stage === 'revote');
  const stage = awaiting ? beat.stage : game.stage;
  const key = `${game.round}:${stage}:${game.log.length}:${beat.type}`;
  useEffect(() => {
    setDraft('');
    setProblem(undefined);
  }, [key]);
  const name = (id: string) => seats.find((seat) => seat.id === id)?.name ?? '';
  const spectator = !game.alive.includes(game.userSeat);

  if (voting) {
    return (
      <div className="uc-action" data-mode="vote">
        <span className="uc-action-prompt">
          {selected
            ? t('gameCenter.undercover.voteFor', { name: name(selected) })
            : beat.stage === 'revote'
              ? t('gameCenter.undercover.revotePrompt')
              : t('gameCenter.undercover.votePrompt')}
        </span>
        <span className="uc-countdown" data-low={remaining <= 10 || undefined}>
          {t('gameCenter.undercover.seconds', { count: remaining })}
        </span>
        <button
          className="uc-ghost"
          disabled={submitting}
          onClick={() => void onVote(null)}
          type="button"
        >
          {t('gameCenter.undercover.abstain')}
        </button>
        <button
          className="uc-primary"
          disabled={!selected || submitting}
          onClick={() => void onVote(selected)}
          type="button"
        >
          {t('gameCenter.undercover.confirmVote')}
        </button>
      </div>
    );
  }

  if (awaiting) {
    const submit = async () => {
      const result = await onText(draft);
      setProblem(result);
    };
    return (
      <form
        className="uc-action"
        data-mode="text"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <span className="uc-action-prompt">{t(`gameCenter.undercover.yourTurn.${stage}`)}</span>
        <input
          aria-invalid={problem ? true : undefined}
          aria-label={t(`gameCenter.undercover.yourTurn.${stage}`)}
          autoFocus
          className="uc-input"
          disabled={submitting}
          maxLength={MAX_LENGTH[stage]}
          onChange={(event) => {
            setDraft(event.target.value);
            setProblem(undefined);
          }}
          placeholder={t(`gameCenter.undercover.placeholders.${stage}`)}
          value={draft}
        />
        <span className="uc-countdown" data-low={remaining <= 10 || undefined}>
          {t('gameCenter.undercover.seconds', { count: remaining })}
        </span>
        {stage === 'statement' && (
          <button
            className="uc-ghost"
            disabled={submitting}
            onClick={() => void onText(null)}
            type="button"
          >
            {t('gameCenter.undercover.skip')}
          </button>
        )}
        <button
          aria-label={t('gameCenter.undercover.send')}
          className="uc-primary uc-icon-button"
          disabled={!draft.trim() || submitting}
          type="submit"
        >
          <Send aria-hidden="true" size={16} />
        </button>
        {problem && (
          <p className="uc-action-error" role="alert">
            {t(`gameCenter.undercover.errors.${problem}`)}
          </p>
        )}
      </form>
    );
  }

  const status =
    beat.type === 'thinking'
      ? t('gameCenter.undercover.status.thinking', { name: name(beat.seat) })
      : beat.type === 'line'
        ? t('gameCenter.undercover.status.speaking', { name: name(beat.seat) })
        : beat.type === 'tally'
          ? t('gameCenter.undercover.status.tally')
          : beat.type === 'waiting-votes'
            ? t('gameCenter.undercover.panel.voting')
            : beat.type === 'deal'
              ? t('gameCenter.undercover.status.deal')
              : beat.type === 'out' || beat.type === 'none' || beat.type === 'tied'
                ? t('gameCenter.undercover.status.result')
                : '';
  return (
    <div className="uc-action" data-mode="status">
      <span className="uc-action-prompt" aria-live="polite">
        {spectator && <span className="uc-spectator">{t('gameCenter.undercover.spectator')}</span>}
        {status}
      </span>
      {beat.type === 'line' && (
        <button className="uc-ghost" onClick={onSkipLine} type="button">
          <SkipForward aria-hidden="true" size={14} />
          {t('gameCenter.undercover.skipLine')}
        </button>
      )}
      {spectator && (
        <button
          aria-pressed={speed === 2}
          className="uc-ghost"
          onClick={() => onSpeed(speed === 2 ? 1 : 2)}
          type="button"
        >
          <FastForward aria-hidden="true" size={14} />
          {t('gameCenter.undercover.speedUp')}
        </button>
      )}
    </div>
  );
}
