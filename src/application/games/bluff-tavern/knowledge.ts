import type { BluffGameView } from '../../../shared/games/bluff-tavern/view.ts';
import { elapsed, turnOptions, type Card, type MatchState, type RoundSummary } from './cards.ts';
import { TURN_SECONDS } from '../../../shared/games/bluff-tavern/scoring.ts';

/**
 * 一个座位能知道的全部信息（设计 6.4）。用户视图和角色提示词都只从这里取，
 * 所以别人的手牌、未翻开的牌面和没公开的案底上限从结构上就到不了视图和提示词。
 */

export interface SeatKnowledge {
  seat: string;
  game: Omit<BluffGameView, 'thinkingSeat' | 'userTurn'>;
  history: RoundSummary[];
  /** 这一轮之前每个人的章数（翻牌阶段用来不剧透罚的结果）。 */
  stampsBeforeReveal: Record<string, number>;
}

function cardView(card: Card) {
  return { id: card.id, face: card.face };
}

export function knowledgeOf(state: MatchState, seat: string): SeatKnowledge {
  const { game } = state;
  const settled = game.stage === 'settled' || state.finished;
  const limits: Record<string, number> = {};
  for (const id of Object.keys(game.custody.limits))
    if (settled || game.custody.jailed.includes(id)) limits[id] = game.custody.limits[id]!;
  const reveal = game.reveal;
  const stampsBeforeReveal = { ...game.custody.stamps };
  if (reveal && game.stage === 'reveal') stampsBeforeReveal[reveal.loser] = reveal.stampsBefore;
  return {
    seat,
    history: game.history,
    stampsBeforeReveal,
    game: {
      index: game.index,
      round: game.round,
      stage: game.stage,
      wild: game.wild,
      target: game.target,
      dealt: { ...game.dealt },
      hand: (game.hands[seat] ?? []).map(cardView),
      pile: game.pile.map((entry) => ({
        id: entry.id,
        seat: entry.seat,
        count: entry.cards.length,
        ...(entry.lineId ? { lineId: entry.lineId } : {}),
      })),
      turnSeat: game.turnSeat,
      stamps: { ...game.custody.stamps },
      jailed: [...game.custody.jailed],
      limits,
      stats: structuredClone(game.stats),
      reveal: reveal
        ? {
            id: reveal.id,
            accused: reveal.accused,
            challenger: reveal.challenger,
            cards: reveal.cards.map(cardView),
            lie: reveal.lie,
            loser: reveal.loser,
            stamps: reveal.stamps,
            jailed: reveal.jailed,
            ...(reveal.jailed ? { limit: game.custody.limits[reveal.loser]! } : {}),
            ...(reveal.challengeLineId ? { challengeLineId: reveal.challengeLineId } : {}),
            reactions: structuredClone(reveal.reactions),
          }
        : null,
      lines: game.lines.map((line) => ({ ...line })),
      winner: game.winner,
    },
  };
}

/** 用户视图：座位知识加上计时与“谁在犹豫”。 */
export function userGameView(
  state: MatchState,
  now: number,
  thinkingSeat: string | undefined,
): BluffGameView {
  const { game: known } = knowledgeOf(state, state.userSeat);
  const turn = state.game.userTurn;
  const options = turnOptions(state.game);
  return {
    ...known,
    ...(thinkingSeat ? { thinkingSeat } : {}),
    userTurn: turn
      ? {
          id: turn.id,
          shown: turn.shown,
          elapsed: Math.round(elapsed(turn.clock, now) * 1000) / 1000,
          limit: TURN_SECONDS,
          canPlay: options.canPlay,
          canChallenge: options.canChallenge,
        }
      : null,
  };
}

/** 手里有几张：发的张数减去本轮出过的张数。 */
export function cardsLeft(known: SeatKnowledge['game'], seat: string): number {
  const played = known.pile
    .filter((entry) => entry.seat === seat)
    .reduce((sum, entry) => sum + entry.count, 0);
  return (known.dealt[seat] ?? 0) - played;
}
