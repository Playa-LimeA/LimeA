import {
  ANSWER_CHANCES,
  isCorrectGuess,
  mentionsAnswer,
  painterScore,
  rankPoints,
  timePoints,
} from '../../../../../../shared/games/draw-guess/scoring';
import type { DemoWord } from './demo-data';

export interface GuesserState {
  chancesLeft: number;
  correctAt?: number;
  rank?: number;
}

export type FeedItem =
  | { id: number; kind: 'wrong'; playerId: string; text: string }
  | { id: number; kind: 'correct'; playerId: string; points: number; viaChat: boolean }
  | { id: number; kind: 'out'; playerId: string }
  | { id: number; kind: 'chat'; playerId: string; text: string }
  | { id: number; kind: 'hidden'; playerId: string }
  | { id: number; kind: 'extra'; playerId: string };

export interface RoundState {
  word: DemoWord;
  painterId: string;
  guessers: Record<string, GuesserState>;
  feed: FeedItem[];
  bubbles: Record<string, { text: string; at: number }>;
  correctCount: number;
  extraAt?: number;
}

export type RoundAction =
  | { type: 'guess'; playerId: string; text: string; at: number }
  | { type: 'chat'; playerId: string; text: string; at: number }
  | { type: 'extra'; at: number };

export function createRound(
  word: DemoWord,
  painterId: string,
  playerIds: readonly string[],
): RoundState {
  const guessers: Record<string, GuesserState> = {};
  for (const id of playerIds) if (id !== painterId) guessers[id] = { chancesLeft: ANSWER_CHANCES };
  return { word, painterId, guessers, feed: [], bubbles: {}, correctCount: 0 };
}

export function canGuess(state: RoundState, playerId: string): boolean {
  const guesser = state.guessers[playerId];
  return Boolean(guesser && guesser.correctAt === undefined && guesser.chancesLeft > 0);
}

export function allResolved(state: RoundState): boolean {
  return Object.keys(state.guessers).every((id) => !canGuess(state, id));
}

type NewFeedItem = FeedItem extends infer Item
  ? Item extends FeedItem
    ? Omit<Item, 'id'>
    : never
  : never;

let feedId = 0;

function push(state: RoundState, item: NewFeedItem): FeedItem[] {
  feedId += 1;
  return [...state.feed, { ...item, id: feedId } as FeedItem];
}

function answer(
  state: RoundState,
  playerId: string,
  text: string,
  at: number,
  viaChat: boolean,
): RoundState {
  const guesser = state.guessers[playerId];
  if (!guesser || !canGuess(state, playerId)) return state;
  if (isCorrectGuess(text, state.word.answer, state.word.aliases) || viaChat) {
    const rank = state.correctCount + 1;
    return {
      ...state,
      correctCount: rank,
      guessers: { ...state.guessers, [playerId]: { ...guesser, correctAt: at, rank } },
      feed: push(state, {
        kind: 'correct',
        playerId,
        points: timePoints(at) + rankPoints(rank),
        viaChat,
      }),
    };
  }
  const chancesLeft = guesser.chancesLeft - 1;
  const next = {
    ...state,
    guessers: { ...state.guessers, [playerId]: { ...guesser, chancesLeft } },
    feed: push(state, { kind: 'wrong', playerId, text: text.trim() }),
  };
  return chancesLeft > 0 ? next : { ...next, feed: push(next, { kind: 'out', playerId }) };
}

export function roundReducer(state: RoundState, action: RoundAction): RoundState {
  switch (action.type) {
    case 'guess':
      return answer(state, action.playerId, action.text, action.at, false);
    case 'chat': {
      const text = action.text.trim();
      if (!text) return state;
      if (mentionsAnswer(text, state.word.answer, state.word.aliases)) {
        // 还能答题的人在聊天里说出答案，按答对处理；其他人的消息隐藏。
        if (canGuess(state, action.playerId))
          return answer(state, action.playerId, text, action.at, true);
        return { ...state, feed: push(state, { kind: 'hidden', playerId: action.playerId }) };
      }
      return {
        ...state,
        feed: push(state, { kind: 'chat', playerId: action.playerId, text }),
        bubbles: { ...state.bubbles, [action.playerId]: { text, at: action.at } },
      };
    }
    case 'extra':
      if (state.extraAt !== undefined) return state;
      return {
        ...state,
        extraAt: action.at,
        feed: push(state, { kind: 'extra', playerId: state.painterId }),
      };
  }
}

export interface PlayerRoundScore {
  time: number;
  rank: number;
  share: number;
  quick: number;
  total: number;
  correctAt?: number;
  place?: number;
}

export function scoreRound(state: RoundState): Record<string, PlayerRoundScore> {
  const scores: Record<string, PlayerRoundScore> = {};
  let firstCorrect: number | undefined;
  for (const [id, guesser] of Object.entries(state.guessers)) {
    if (guesser.correctAt === undefined || guesser.rank === undefined) {
      scores[id] = { time: 0, rank: 0, share: 0, quick: 0, total: 0 };
      continue;
    }
    if (firstCorrect === undefined || guesser.correctAt < firstCorrect)
      firstCorrect = guesser.correctAt;
    const time = timePoints(guesser.correctAt);
    const rank = rankPoints(guesser.rank);
    scores[id] = {
      time,
      rank,
      share: 0,
      quick: 0,
      total: time + rank,
      correctAt: guesser.correctAt,
      place: guesser.rank,
    };
  }
  const painter = painterScore(
    state.correctCount,
    Object.keys(state.guessers).length,
    firstCorrect,
  );
  scores[state.painterId] = {
    time: 0,
    rank: 0,
    share: painter.share,
    quick: painter.quickBonus,
    total: painter.total,
  };
  return scores;
}
