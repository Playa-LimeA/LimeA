const minute = 60_000;

const actionMinutes = { post: 120, comment: 40, like: 20 } as const;
const paceMultiplier = { quiet: 2, regular: 1, lively: 0.5 } as const;
const levelMultiplier = { low: 2, medium: 1, high: 0.5 } as const;
const circleGapMinutes = { quiet: 10, regular: 5, lively: 2 } as const;

type Pace = keyof typeof paceMultiplier;

export function nextMomentWindowAt(now: number, pace: Pace): number {
  return now + circleGapMinutes[pace] * minute;
}

/** 从本次排期的实际时刻起算，休眠或退出期间错过的时间段不产生补发机会。 */
export function nextMomentDueAt(input: {
  now: number;
  action: keyof typeof actionMinutes;
  pace: Pace;
  level: keyof typeof levelMultiplier | 'off';
  /** 由调用方采样的 [0, 1] 随机数，0.5 表示按基准间隔排期。 */
  random: number;
  first?: boolean;
}): number | null {
  const { now, action, pace, level, random } = input;
  if (level === 'off') return null;
  // 首次入圈的几个动作也错峰，后续全部按各自的完整间隔排期。
  if (input.first) return now + Math.round(15_000 + random * 30_000);
  const interval = actionMinutes[action] * minute * paceMultiplier[pace] * levelMultiplier[level];
  return now + Math.round(interval * (0.8 + random * 0.4));
}
