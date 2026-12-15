import { Check, Hourglass, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasDocument } from '@limea/plugin-api/canvas';
import type { ChainView } from '../../../../../../../shared/games/draw-guess/chain-view';
import type {
  DrawingSegment,
  FeedEntry,
  MatchView,
} from '../../../../../../../shared/games/draw-guess/view';
import { Feed } from '../feed';
import type { MatchAction } from '../match-client';
import type { PlayerFace } from '../players';
import { SketchBoard } from '../sketch-board';
import { Picture } from './picture';

/**
 * 接龙对局页：每一轮用户都有一棒，画或猜；交完就等其他人。
 * 只显示每个人这一轮交了没有，不泄露别的链的画和词。
 */
export function ChainScreen({
  view,
  chain,
  faces,
  feed,
  elapsed,
  act,
  onDrawing,
}: {
  view: MatchView;
  chain: ChainView;
  faces: Record<string, PlayerFace>;
  feed: readonly FeedEntry[];
  elapsed: number;
  act: (action: MatchAction) => Promise<unknown>;
  onDrawing: (key: number, document: CanvasDocument) => void;
}) {
  const { t } = useTranslation('shell');
  const left =
    chain.limit !== null && view.status === 'active'
      ? Math.max(0, Math.ceil(chain.limit - elapsed))
      : null;
  const task = chain.task;
  const roundLabel = t('gameCenter.drawGuess.chain.roundOf', {
    index: Math.min(chain.round, chain.rounds - 1) + 1,
    count: chain.rounds,
  });

  // 轮到用户画：画板铺满整个对局区，题目在顶部便利贴上，计时在左上角。
  if (chain.phase === 'rounds' && task && !task.done && task.kind === 'draw' && task.word)
    return (
      <SketchBoard
        corner={<ClockCard label={roundLabel} left={left} />}
        key={task.key}
        layout="full"
        onChange={(document) => onDrawing(task.key, document)}
        onSubmit={() => void act({ op: 'submit-drawing', step: task.key })}
        readOnly={view.status !== 'active'}
        top={
          <div className="dg-sketch-banner">
            <div className="dg-sketch-note">
              <span>{t('gameCenter.drawGuess.chain.yourWord')}</span>
              <strong>{task.word}</strong>
            </div>
            <RoundProgress chain={chain} faces={faces} />
          </div>
        }
      />
    );

  return (
    <section className="dg-chain">
      <header className="dg-chain-head">
        <p className="dg-eyebrow">{roundLabel}</p>
        <RoundProgress chain={chain} faces={faces} />
        {left !== null && (
          <p className="dg-chain-clock">{t('gameCenter.drawGuess.seconds', { count: left })}</p>
        )}
      </header>

      <div className="dg-chain-stage">
        {chain.phase === 'choosing' ? (
          <ChainChoice
            choices={chain.choices ?? []}
            left={left ?? 0}
            onChoose={(choice) => void act({ op: 'choose-word', choice })}
          />
        ) : task && !task.done && task.kind === 'guess' ? (
          <MyGuess
            key={task.key}
            step={task.key}
            picture={task.picture ?? []}
            awaitingShown={Boolean(chain.awaitingShown)}
            onShown={() => void act({ op: 'turn-shown', step: task.key })}
            onGuess={(text) => void act({ op: 'guess', text })}
          />
        ) : (
          <Waiting chain={chain} faces={faces} thinking={view.thinking} />
        )}
      </div>

      <aside className="dg-chain-side">
        <Feed items={feed} seats={view.seats} faces={faces} />
        <ChatBar
          disabled={view.status !== 'active'}
          onSubmit={(text) => void act({ op: 'chat', text })}
        />
      </aside>
    </section>
  );
}

/** 这一轮每个人交了没有：头像加勾，不显示任何内容。 */
function RoundProgress({ chain, faces }: { chain: ChainView; faces: Record<string, PlayerFace> }) {
  const { t } = useTranslation('shell');
  return (
    <ol className="dg-chain-track">
      {chain.progress.map((item) => {
        const face = faces[item.seat];
        return (
          <li
            className="dg-chain-node"
            data-done={item.done || undefined}
            key={item.seat}
            style={{ '--node': face?.color ?? '#888' } as CSSProperties}
            title={t(
              item.done
                ? 'gameCenter.drawGuess.chain.nodeDone'
                : 'gameCenter.drawGuess.chain.nodeWorking',
              { name: face?.name ?? '' },
            )}
          >
            {item.done ? <Check aria-hidden="true" size={14} /> : [...(face?.name ?? '?')][0]}
          </li>
        );
      })}
    </ol>
  );
}

function ChainChoice({
  choices,
  left,
  onChoose,
}: {
  choices: readonly { answer: string; category: string }[];
  left: number;
  onChoose: (choice: number) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <section className="dg-choose">
      <h2>{t('gameCenter.drawGuess.chain.chooseTitle')}</h2>
      <p className="dg-muted">{t('gameCenter.drawGuess.chain.chooseHint', { seconds: left })}</p>
      <div className="dg-choose-list">
        {choices.map((choice, position) => (
          <button key={choice.answer} onClick={() => onChoose(position)} type="button">
            <strong>{choice.answer}</strong>
            <span>{choice.category}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** 画板左上角的计时卡片：一块小黑板。 */
function ClockCard({ label, left }: { label: string; left: number | null }) {
  const { t } = useTranslation('shell');
  return (
    <div className="dg-sketch-clock" data-urgent={left !== null && left <= 10 ? true : undefined}>
      <span>{label}</span>
      <strong>
        <Hourglass aria-hidden="true" size={20} />
        {left === null ? '—' : t('gameCenter.drawGuess.seconds', { count: left })}
      </strong>
    </div>
  );
}

/** 轮到用户猜：只给上一棒的画，渲染出来后回报一次，倒计时才开始。 */
function MyGuess({
  step,
  picture,
  awaitingShown,
  onShown,
  onGuess,
}: {
  step: number;
  picture: readonly DrawingSegment[];
  awaitingShown: boolean;
  onShown: () => void;
  onGuess: (text: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [text, setText] = useState('');
  const reported = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!awaitingShown || reported.current === step) return;
    reported.current = step;
    onShown();
    // onShown 每帧都是新函数，这里只在棒次变化时回报一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingShown, step]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    setText('');
    onGuess(trimmed);
  };
  return (
    <div className="dg-chain-guess">
      <p className="dg-chain-word">{t('gameCenter.drawGuess.chain.guessHint')}</p>
      <div className="dg-canvas-frame">
        <Picture segments={picture} />
      </div>
      <form className="dg-chain-input" onSubmit={submit}>
        <input
          aria-label={t('gameCenter.drawGuess.chain.guessLabel')}
          maxLength={20}
          onChange={(event) => setText(event.target.value)}
          placeholder={t('gameCenter.drawGuess.chain.guessPlaceholder')}
          value={text}
        />
        <button className="dg-primary" disabled={!text.trim()} type="submit">
          <Send aria-hidden="true" size={16} /> {t('gameCenter.drawGuess.chain.submitGuess')}
        </button>
      </form>
    </div>
  );
}

/** 用户这一棒交完了：说明还在等谁；这一棒是系统代答的要说明原因。 */
function Waiting({
  chain,
  faces,
  thinking,
}: {
  chain: ChainView;
  faces: Record<string, PlayerFace>;
  thinking: boolean;
}) {
  const { t } = useTranslation('shell');
  const pending = chain.progress
    .filter((item) => !item.done)
    .map((item) => faces[item.seat]?.name ?? '')
    .filter(Boolean);
  if (chain.task?.brokenBefore)
    return (
      <section className="dg-chain-broken">
        <h2>{t('gameCenter.drawGuess.chain.brokenTitle')}</h2>
        <p className="dg-muted">{t('gameCenter.drawGuess.chain.brokenHint')}</p>
      </section>
    );
  return (
    <section className="dg-chain-waiting">
      <Hourglass aria-hidden="true" size={28} />
      <h2>
        {pending.length > 0
          ? t('gameCenter.drawGuess.chain.waitingOthers', { names: pending.join('、') })
          : t('gameCenter.drawGuess.chain.waitingNext')}
      </h2>
      <p className="dg-muted">
        {t(
          thinking
            ? 'gameCenter.drawGuess.chain.waitingBusy'
            : 'gameCenter.drawGuess.chain.waitingHint',
        )}
      </p>
    </section>
  );
}

/** 聊天输入框：接龙里聊天只是气氛，不参与答题。 */
function ChatBar({ disabled, onSubmit }: { disabled: boolean; onSubmit: (text: string) => void }) {
  const { t } = useTranslation('shell');
  const [text, setText] = useState('');
  return (
    <form
      className="dg-chain-chat"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = text.trim();
        if (!trimmed) return;
        setText('');
        onSubmit(trimmed);
      }}
    >
      <input
        aria-label={t('gameCenter.drawGuess.chatLabel')}
        disabled={disabled}
        maxLength={40}
        onChange={(event) => setText(event.target.value)}
        placeholder={t('gameCenter.drawGuess.chatPlaceholder')}
        value={text}
      />
    </form>
  );
}
