import { useCallback, useState } from 'react';
import type { GamePageProps } from '../../game-registry';
import { DEMO_PLAYERS, DEMO_ROUNDS, type BanterLevel } from './demo-data';
import { Lobby } from './lobby';
import { Results, type GalleryItem, type PlayerTotals } from './results';
import { RoundScreen, type RoundOutcome } from './round-screen';
import './draw-guess.css';

type Phase = { kind: 'lobby' } | { kind: 'round'; index: number } | { kind: 'results' };

function emptyTotals(): Record<string, PlayerTotals> {
  return Object.fromEntries(
    DEMO_PLAYERS.map((player) => [
      player.id,
      { total: 0, firstCorrectCount: 0, correctCount: 0, bestPainter: 0 },
    ]),
  );
}

/** 你画我猜占位版：界面完整，对局由本地演示脚本驱动，不调用模型、不写数据库。 */
export default function DrawGuessGame({ onExit }: GamePageProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'lobby' });
  const [banter, setBanter] = useState<BanterLevel>(2);
  const [totals, setTotals] = useState(emptyTotals);
  const [gallery, setGallery] = useState<GalleryItem[]>([]);

  const finishRound = useCallback((index: number, outcome: RoundOutcome) => {
    setTotals((current) => {
      const next = { ...current };
      for (const [id, score] of Object.entries(outcome.scores)) {
        const before = next[id];
        if (!before) continue;
        const isPainter = id === outcome.painterId;
        next[id] = {
          total: before.total + score.total,
          firstCorrectCount: before.firstCorrectCount + (score.place === 1 ? 1 : 0),
          correctCount: before.correctCount + (score.correctAt !== undefined ? 1 : 0),
          bestPainter: isPainter ? Math.max(before.bestPainter, score.total) : before.bestPainter,
        };
        const fastest =
          score.correctAt !== undefined
            ? Math.min(before.fastest ?? Infinity, score.correctAt)
            : before.fastest;
        if (fastest !== undefined) next[id].fastest = fastest;
      }
      return next;
    });
    setGallery((items) => [
      ...items,
      { painterId: outcome.painterId, answer: outcome.answer, image: outcome.image },
    ]);
    setPhase(
      index + 1 < DEMO_ROUNDS.length ? { kind: 'round', index: index + 1 } : { kind: 'results' },
    );
  }, []);

  const round = phase.kind === 'round' ? DEMO_ROUNDS[phase.index] : undefined;

  const restart = () => {
    setTotals(emptyTotals());
    setGallery([]);
    setPhase({ kind: 'lobby' });
  };

  return (
    <div className="draw-guess">
      {phase.kind === 'lobby' && (
        <Lobby
          banter={banter}
          onBanter={setBanter}
          onStart={() => setPhase({ kind: 'round', index: 0 })}
          players={DEMO_PLAYERS}
          rounds={DEMO_ROUNDS.length}
        />
      )}
      {phase.kind === 'round' && round && (
        <RoundScreen
          banter={banter}
          count={DEMO_ROUNDS.length}
          index={phase.index}
          key={phase.index}
          onDone={(outcome) => finishRound(phase.index, outcome)}
          players={DEMO_PLAYERS}
          round={round}
          totals={Object.fromEntries(
            Object.entries(totals).map(([id, value]) => [id, value.total]),
          )}
        />
      )}
      {phase.kind === 'results' && (
        <Results
          gallery={gallery}
          onAgain={restart}
          onExit={onExit}
          players={DEMO_PLAYERS}
          totals={totals}
        />
      )}
    </div>
  );
}
