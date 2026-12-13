import { FastForward, Send, SkipForward } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { USER_ID, type DemoSeat } from './demo-data';
import type { DemoGame, Stage } from './demo-engine';

/** 用户每一步的时限（秒），与设计文档第 4 节一致。 */
const LIMITS: Record<Stage, number> = {
  describe: 60,
  statement: 30,
  tie: 30,
  vote: 30,
  revote: 30,
};
const MAX_LENGTH: Record<Stage, number> = {
  describe: 30,
  statement: 40,
  tie: 30,
  vote: 30,
  revote: 30,
};

function useCountdown(key: string, seconds: number, active: boolean, onTimeout: () => void) {
  const [left, setLeft] = useState(seconds);
  const timeout = useRef(onTimeout);
  timeout.current = onTimeout;
  useEffect(() => {
    if (!active) return;
    const deadline = Date.now() + seconds * 1000;
    setLeft(seconds);
    const timer = window.setInterval(() => {
      const remain = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setLeft(remain);
      if (remain === 0) {
        window.clearInterval(timer);
        timeout.current();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [key, seconds, active]);
  return left;
}

export interface ActionBarProps {
  game: DemoGame;
  seats: readonly DemoSeat[];
  selected: string | null;
  speed: 1 | 2;
  onSpeed: (speed: 1 | 2) => void;
  onText: (text: string | null) => 'own-word' | 'empty' | undefined;
  onVote: (target: string | null) => void;
  /** 跳过当前这句朗读，直接进入下一步。 */
  onSkipLine: () => void;
}

/** 底部操作条：轮到你时输入或投票，其余时间显示谁在做什么。 */
export function ActionBar({
  game,
  seats,
  selected,
  speed,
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
  const key = `${game.round}:${stage}:${game.nextId}:${beat.type}`;
  const left = useCountdown(key, LIMITS[stage], awaiting, () => {
    if (voting) onVote(null);
    else onText(null);
  });
  useEffect(() => {
    setDraft('');
    setProblem(undefined);
  }, [key]);
  const name = (id: string) => seats.find((seat) => seat.id === id)?.name ?? '';
  const spectator = !game.alive.includes(USER_ID);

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
        <span className="uc-countdown" data-low={left <= 10 || undefined}>
          {t('gameCenter.undercover.seconds', { count: left })}
        </span>
        <button className="uc-ghost" onClick={() => onVote(null)} type="button">
          {t('gameCenter.undercover.abstain')}
        </button>
        <button
          className="uc-primary"
          disabled={!selected}
          onClick={() => onVote(selected)}
          type="button"
        >
          {t('gameCenter.undercover.confirmVote')}
        </button>
      </div>
    );
  }

  if (awaiting) {
    const submit = () => {
      const result = onText(draft);
      setProblem(result);
    };
    return (
      <form
        className="uc-action"
        data-mode="text"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <span className="uc-action-prompt">{t(`gameCenter.undercover.yourTurn.${stage}`)}</span>
        <input
          aria-invalid={problem ? true : undefined}
          aria-label={t(`gameCenter.undercover.yourTurn.${stage}`)}
          autoFocus
          className="uc-input"
          maxLength={MAX_LENGTH[stage]}
          onChange={(event) => {
            setDraft(event.target.value);
            setProblem(undefined);
          }}
          placeholder={t(`gameCenter.undercover.placeholders.${stage}`)}
          value={draft}
        />
        <span className="uc-countdown" data-low={left <= 10 || undefined}>
          {t('gameCenter.undercover.seconds', { count: left })}
        </span>
        {stage === 'statement' && (
          <button className="uc-ghost" onClick={() => onText(null)} type="button">
            {t('gameCenter.undercover.skip')}
          </button>
        )}
        <button
          aria-label={t('gameCenter.undercover.send')}
          className="uc-primary uc-icon-button"
          disabled={!draft.trim()}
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
          : beat.type === 'banner'
            ? t(`gameCenter.undercover.stages.${beat.stage}`)
            : beat.type === 'deal'
              ? t('gameCenter.undercover.status.deal')
              : beat.type === 'out' || beat.type === 'none'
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
