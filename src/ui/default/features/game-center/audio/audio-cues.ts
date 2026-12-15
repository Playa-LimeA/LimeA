/**
 * 决定这一帧要播哪些音效：拿上一次和这一次的状态比较，只对新出现的情况出声。
 * 上一次为空（对局页刚挂载的第一帧）时只记录、不播放，所以回到暂停的对局不会补响。
 */

export type SfxCue =
  | 'deal'
  | 'stage'
  | 'your-turn'
  | 'tick'
  | 'tally'
  | 'tie'
  | 'out-civilian'
  | 'out-undercover'
  | 'win'
  | 'lose'
  | 'round-start'
  | 'correct'
  | 'correct-self'
  | 'reveal'
  | 'fanfare'
  | 'drumroll'
  | 'reveal-hit';

export interface UndercoverCueState {
  /** 当前这一拍的标识（局号、回放游标和拍的类型），同一拍重复渲染时不变。 */
  beatKey: string;
  beat: string;
  /** 出局这一拍公布的身份。 */
  outRole?: 'civilian' | 'undercover';
  /** 一局结束这一拍里，用户所在一方是否获胜。 */
  userWon?: boolean;
  stage: string;
  /** 轮到用户的步骤编号；没轮到时为 null。 */
  turnId: number | null;
  /** 用户这一步还剩几秒（整数）；没在倒计时时为 null。 */
  remaining: number | null;
}

const UNDERCOVER_TICK_FROM = 5;

export function undercoverCues(
  prev: UndercoverCueState | undefined,
  next: UndercoverCueState,
): SfxCue[] {
  if (!prev) return [];
  const cues: SfxCue[] = [];
  if (next.beatKey !== prev.beatKey) {
    if (next.beat === 'deal') cues.push('deal');
    else if (next.beat === 'tally') cues.push('tally');
    else if (next.beat === 'tied') cues.push('tie');
    else if (next.beat === 'out' && next.outRole)
      cues.push(next.outRole === 'undercover' ? 'out-undercover' : 'out-civilian');
    else if (next.beat === 'over' && next.userWon !== undefined)
      cues.push(next.userWon ? 'win' : 'lose');
  }
  if (next.turnId !== null && next.turnId !== prev.turnId) cues.push('your-turn');
  // 阶段切换只在没有更具体的音效时响，避免同一刻叠两声。
  if (cues.length === 0 && next.stage !== prev.stage && next.beat !== 'deal') cues.push('stage');
  if (
    next.turnId !== null &&
    next.turnId === prev.turnId &&
    next.remaining !== null &&
    next.remaining !== prev.remaining &&
    next.remaining >= 1 &&
    next.remaining <= UNDERCOVER_TICK_FROM
  )
    cues.push('tick');
  return cues;
}

export interface DrawGuessCueState {
  finished: boolean;
  round: number | null;
  phase: 'choosing' | 'drawing' | 'reveal' | null;
  /** 作画阶段还剩几秒（整数）；不在作画时为 null。 */
  remaining: number | null;
  /** 这一轮推送里所有猜中条目的编号和是谁猜中的。 */
  correct: { id: string; self: boolean }[];
}

const DRAW_TICK_FROM = 10;

export function drawGuessCues(
  prev: DrawGuessCueState | undefined,
  next: DrawGuessCueState,
): SfxCue[] {
  if (!prev) return [];
  if (next.finished) return prev.finished ? [] : ['fanfare'];
  const cues: SfxCue[] = [];
  const phaseChanged = next.round !== prev.round || next.phase !== prev.phase;
  if (phaseChanged && next.phase === 'drawing') cues.push('round-start');
  if (phaseChanged && next.phase === 'reveal') cues.push('reveal');
  const seen = new Set(prev.correct.map((item) => item.id));
  const fresh = next.correct.filter((item) => !seen.has(item.id));
  if (fresh.some((item) => item.self)) cues.push('correct-self');
  else if (fresh.length > 0) cues.push('correct');
  if (
    !phaseChanged &&
    next.phase === 'drawing' &&
    next.remaining !== null &&
    next.remaining !== prev.remaining &&
    next.remaining >= 1 &&
    next.remaining <= DRAW_TICK_FROM
  )
    cues.push('tick');
  return cues;
}
