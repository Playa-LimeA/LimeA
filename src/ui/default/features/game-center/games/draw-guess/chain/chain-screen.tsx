import { Pause, Pencil, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasDocument, CanvasEditor } from '@limea/plugin-api/canvas';
import type { ChainView } from '../../../../../../../shared/games/draw-guess/chain-view';
import type { FeedEntry, MatchView } from '../../../../../../../shared/games/draw-guess/view';
import { mountCanvas } from '../../../../canvas/canvas-editor';
import { Feed } from '../feed';
import type { MatchAction } from '../match-client';
import type { PlayerFace } from '../players';
import { Picture } from './picture';

const SAVE_DELAY_MS = 1500;

/** 接龙对局页：轮到用户就画或猜，否则只显示进度和聊天，不泄露任何画面。 */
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
  onDrawing: (step: number, document: CanvasDocument) => void;
}) {
  const { t } = useTranslation('shell');
  const left =
    chain.limit !== null && view.status === 'active'
      ? Math.max(0, Math.ceil(chain.limit - elapsed))
      : null;
  const step = chain.steps[chain.current];
  const actor = step ? (faces[step.seat]?.name ?? '') : '';

  return (
    <section className="dg-chain">
      <header className="dg-chain-head">
        <p className="dg-eyebrow">
          {t('gameCenter.drawGuess.chain.stepOf', {
            index: Math.min(chain.current, chain.stepCount - 1) + 1,
            count: chain.stepCount,
          })}
        </p>
        <ChainTrack chain={chain} faces={faces} />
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
        ) : chain.mine && chain.myWord !== undefined ? (
          <MyDrawing
            step={chain.current}
            word={chain.myWord}
            readOnly={view.status !== 'active'}
            onDrawing={onDrawing}
            onDone={() => void act({ op: 'submit-drawing', step: chain.current })}
          />
        ) : chain.mine ? (
          <MyGuess
            step={chain.current}
            chain={chain}
            onShown={() => void act({ op: 'turn-shown', step: chain.current })}
            onGuess={(text) => void act({ op: 'guess', text })}
          />
        ) : (
          <Waiting actor={actor} kind={step?.kind ?? 'draw'} thinking={view.thinking} />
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

/** 顶部进度条：只显示每一棒是谁、画还是猜、有没有完成，不显示任何内容。 */
function ChainTrack({ chain, faces }: { chain: ChainView; faces: Record<string, PlayerFace> }) {
  const { t } = useTranslation('shell');
  return (
    <ol className="dg-chain-track">
      {chain.steps.map((step) => {
        const face = faces[step.seat];
        return (
          <li
            className="dg-chain-node"
            data-current={step.index === chain.current || undefined}
            data-done={step.done || undefined}
            key={step.index}
            style={{ '--node': face?.color ?? '#888' } as CSSProperties}
            title={t(
              step.kind === 'draw'
                ? 'gameCenter.drawGuess.chain.nodeDraw'
                : 'gameCenter.drawGuess.chain.nodeGuess',
              { name: face?.name ?? '' },
            )}
          >
            {step.kind === 'draw' ? (
              <Pencil aria-hidden="true" size={14} />
            ) : (
              <span aria-hidden="true">?</span>
            )}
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

/** 轮到用户画：画板加题目，可以提前交。 */
function MyDrawing({
  step,
  word,
  readOnly,
  onDrawing,
  onDone,
}: {
  step: number;
  word: string;
  readOnly: boolean;
  onDrawing: (step: number, document: CanvasDocument) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('shell');
  const { i18n } = useTranslation('shell');
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<CanvasEditor>(undefined);
  const latest = useRef<CanvasDocument>({ version: 1, shapes: [] });
  const save = useRef(onDrawing);
  save.current = onDrawing;
  useEffect(() => {
    if (!host.current) return;
    let timer = 0;
    let pending: CanvasDocument | undefined;
    const flush = () => {
      if (pending) save.current(step, pending);
      pending = undefined;
    };
    const mount = document.createElement('div');
    host.current.append(mount);
    const instance = mountCanvas(mount, {
      document: latest.current,
      readOnly: false,
      language: i18n.language,
      onChange: (next) => {
        latest.current = next;
        pending = next;
        window.clearTimeout(timer);
        timer = window.setTimeout(flush, SAVE_DELAY_MS);
      },
    });
    editor.current = instance;
    return () => {
      window.clearTimeout(timer);
      flush();
      editor.current = undefined;
      window.setTimeout(() => {
        instance.destroy();
        mount.remove();
      });
    };
  }, [i18n.language, step]);
  useEffect(() => {
    editor.current?.setReadOnly(readOnly);
  }, [readOnly]);
  return (
    <div className="dg-chain-draw">
      <p className="dg-chain-word">
        {t('gameCenter.drawGuess.chain.yourWord')}
        <strong>{word}</strong>
      </p>
      <div className="dg-canvas-host" ref={host} />
      <button className="dg-primary" disabled={readOnly} onClick={onDone} type="button">
        {t('gameCenter.drawGuess.chain.doneDrawing')}
      </button>
    </div>
  );
}

/** 轮到用户猜：只给上一棒的画，渲染出来后回报一次，倒计时才开始。 */
function MyGuess({
  step,
  chain,
  onShown,
  onGuess,
}: {
  step: number;
  chain: ChainView;
  onShown: () => void;
  onGuess: (text: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [text, setText] = useState('');
  const reported = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!chain.awaitingShown || reported.current === step) return;
    reported.current = step;
    onShown();
    // onShown 每帧都是新函数，这里只在棒次变化时回报一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain.awaitingShown, step]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    setText('');
    onGuess(trimmed);
  };
  if (chain.brokenBefore)
    return (
      <section className="dg-chain-broken">
        <h2>{t('gameCenter.drawGuess.chain.brokenTitle')}</h2>
        <p className="dg-muted">{t('gameCenter.drawGuess.chain.brokenHint')}</p>
      </section>
    );
  return (
    <div className="dg-chain-guess">
      <p className="dg-chain-word">{t('gameCenter.drawGuess.chain.guessHint')}</p>
      <div className="dg-canvas-frame">
        <Picture segments={chain.myPicture ?? []} />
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

/** 不轮到用户：只说现在轮到谁、在做什么。 */
function Waiting({
  actor,
  kind,
  thinking,
}: {
  actor: string;
  kind: 'draw' | 'guess';
  thinking: boolean;
}) {
  const { t } = useTranslation('shell');
  return (
    <section className="dg-chain-waiting">
      {kind === 'draw' ? (
        <Pencil aria-hidden="true" size={28} />
      ) : (
        <Pause aria-hidden="true" size={28} />
      )}
      <h2>
        {t(
          kind === 'draw'
            ? 'gameCenter.drawGuess.chain.waitingDraw'
            : 'gameCenter.drawGuess.chain.waitingGuess',
          { name: actor },
        )}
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
