import { useState } from 'react';
import { Check, GitFork, Shield, X } from 'lucide-react';
import type { Frame } from '@/shared/games/ai-wars/match';
import { ExplainedFace, Face, useText } from './art';

export function promptFor({ event, input }: Frame) {
  if (!input || event.stage === 'main') return;
  const items = event.items ?? [];
  const cards = items.length > 0 && items.every((item) => item.card);
  const full = cards || event.stage === 'redraw' || event.stage === 'select';
  // Target prompts must leave the highlighted characters and devices interactive.
  const decision = !full && !items.some((item) => item.target);
  return { items, cards, full, decision };
}

export function Choices({
  frame,
  prompt,
  submit,
  tip,
}: {
  frame: Frame;
  prompt: NonNullable<ReturnType<typeof promptFor>>;
  submit: (ids: number[]) => void;
  tip: string;
}) {
  const t = useText();
  const [picks, select] = useState<number[]>([]);
  const { event: e } = frame;
  const redraw = e.stage === 'redraw';
  const max = e.max ?? 1,
    min = e.min ?? 1;
  const isMulti = redraw || max !== 1 || min !== 1;
  const { items, cards, full, decision } = prompt;
  const response = e.stage === 'response';
  function choose(i: number) {
    if (!isMulti) {
      submit([i]);
      return;
    }
    select((prev) => (prev.includes(i) ? prev.filter((k) => k !== i) : [...prev, i]));
  }
  return (
    <div className={full ? 'aw-veil aw-pick-screen' : 'aw-center'}>
      <section
        className={full ? 'aw-popup aw-prompt' : 'aw-decision aw-prompt'}
        data-prompt={e.stage}
      >
        {decision && (
          <strong className="aw-decision-tag">
            {response ? <Shield aria-hidden /> : <GitFork aria-hidden />}
            {response ? t('应对', 'Respond') : t('抉择', 'Choose')}
          </strong>
        )}
        {redraw && (
          <strong className="aw-lead">
            {frame.lead === 0 ? t('你先手', 'You start') : t('你后手', 'CPU starts')} ·{' '}
            {frame.sides[0].hero}
          </strong>
        )}
        <h2>{e.title}</h2>
        {e.info && <p>{e.info}</p>}
        {redraw && <p className="aw-hint">{tip}</p>}
        <div className={cards ? 'aw-options-cards' : 'aw-options-list'} data-count={items.length}>
          {items.map((item, i) => {
            const selected = picks.includes(i);
            return (
              <button
                key={i}
                type="button"
                data-pick={i}
                aria-pressed={isMulti ? selected : undefined}
                aria-label={item.label}
                disabled={!!item.reason || (!selected && picks.length >= max)}
                onClick={() => choose(i)}
              >
                {cards && item.card ? (
                  <>
                    <Face card={item.card} />
                    {selected && <b>{redraw ? <X /> : <Check />}</b>}
                  </>
                ) : (
                  <>
                    <strong>{item.label}</strong>
                    {(item.reason || item.info) && <small>{item.reason || item.info}</small>}
                  </>
                )}
              </button>
            );
          })}
        </div>
        {redraw && (
          <small>
            {t(
              '每回合摸 1 张。换牌后，后手额外获得 1 张起手牌和「临时算力」。',
              'Draw 1 card per turn. After the redraw, the second player gets 1 extra opening card and Temporary Compute.',
            )}
          </small>
        )}
        {isMulti && (
          <button
            type="button"
            className="aw-paper-button aw-gold"
            data-confirm
            disabled={picks.length < min || picks.length > max}
            onClick={() => submit(picks)}
          >
            {redraw
              ? picks.length
                ? t('换掉 ' + picks.length + ' 张', 'Replace ' + picks.length)
                : t('全部保留', 'Keep all')
              : t('确认选择', 'Confirm') + ' · ' + picks.length + '/' + max}
          </button>
        )}
      </section>
      {!full && frame.opponentCard && <ExplainedFace card={frame.opponentCard} />}
    </div>
  );
}
