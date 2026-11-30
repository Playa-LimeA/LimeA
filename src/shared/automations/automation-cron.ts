/**
 * 定时任务的 cron 解析与下次触发计算（croner）。
 * 只用 croner 做「解析 + 算下次时间」，不用它做实际调度——调度循环由应用层轮询 claim 驱动。
 * 一次性任务的过期窗口语义移植自 ZCode（Apache-2.0），见仓库 NOTICE 的来源记录。
 */
import { Cron } from 'croner';
import type { Automation } from '../contracts/automations.ts';
import {
  StaleOneShotAutomationScheduleError,
  computeScheduleRuleNextRunAt,
  isOneShotAutomation,
} from './automation-schedule.ts';

/** 一次性固定月日 cron「目标刚过去」的可识别窗口。模型对「现在」的时刻常是陈旧的
 * （时间上下文停留在会话/轮开始），把相对请求自算成绝对 cron 时，目标分钟往往已过去
 * 几分钟到几十分钟。窗口内的过期目标视为模型算错、而非用户真想约到下一年：
 * <1min 立即补执行，其余在写库前拒绝并提示改用相对延迟；超过窗口才保留下一年语义。 */
const ONE_SHOT_STALE_TARGET_WINDOW_MS = 30 * 60 * 1_000;
export const AUTOMATION_MISFIRE_GRACE_MS = 60 * 1_000;
const FIXED_CALENDAR_CRON = /^\d+\s+\d+\s+\d+\s+\d+\s+\*$/;

/** 校验 cron 表达式是否合法（5 段，本地时区）；croner 构造时即解析，非法表达式会抛错。 */
export function isValidCronExpr(cronExpr: string): boolean {
  try {
    new Cron(cronExpr);
    return true;
  } catch {
    return false;
  }
}

/** 计算 cron 的下一个触发时间（毫秒时间戳）；返回严格晚于 from 的下一次，无未来触发返回 null。 */
export function computeNextCronRunAt(cronExpr: string, from = Date.now()): number | null {
  const cron = new Cron(cronExpr);
  const next = cron.nextRun(from === undefined ? undefined : new Date(from));
  return next ? next.getTime() : null;
}

/** 任务（结构化规则优先，缺失时回退 cron）的下一个触发时间。 */
export function computeAutomationNextRunAt(
  automation: Pick<Automation, 'cronExpr' | 'scheduleRule'>,
  from = Date.now(),
): number | null {
  return automation.scheduleRule
    ? computeScheduleRuleNextRunAt(automation.scheduleRule, from)
    : computeNextCronRunAt(automation.cronExpr, from);
}

/**
 * 新建任务的首次触发时间。一次性固定月日 cron 如果刚错过目标分钟，下一次会滚到下一年；
 * 仅允许小于一分钟的跨分钟误差立即补执行，已经陈旧的目标必须拒绝并重新计算。
 */
export function computeInitialAutomationNextRunAt(
  automation: Pick<Automation, 'cronExpr' | 'recurring' | 'maxRuns' | 'scheduleRule'>,
  from = Date.now(),
): number | null {
  const nextRunAt = computeAutomationNextRunAt(automation, from);
  if (
    automation.recurring ||
    automation.scheduleRule ||
    !FIXED_CALENDAR_CRON.test(automation.cronExpr.trim())
  ) {
    return nextRunAt;
  }

  const cron = new Cron(automation.cronExpr);
  const previousRun = cron.previousRuns(1, new Date(from))[0]?.getTime();
  const targetAge =
    previousRun !== undefined &&
    from >= previousRun &&
    from - previousRun <= ONE_SHOT_STALE_TARGET_WINDOW_MS
      ? from - previousRun
      : undefined;
  const rolledToNextCalendarOccurrence =
    nextRunAt === null || nextRunAt - from > ONE_SHOT_STALE_TARGET_WINDOW_MS;
  if (targetAge !== undefined && rolledToNextCalendarOccurrence) {
    if (targetAge < AUTOMATION_MISFIRE_GRACE_MS) return from;
    // 把任意过去时间都当作「刚跨分钟」会让算错的相对时间创建后立即执行；
    // 超过一分钟已不能安全推断用户仍想补执行，必须在写库前拒绝。
    throw new StaleOneShotAutomationScheduleError(from - targetAge);
  }
  return nextRunAt;
}

/** 一次性任务派发后不再推进调度；循环任务按规则/ cron 计算。 */
export function computeFollowupAutomationNextRunAt(
  automation: Pick<Automation, 'cronExpr' | 'recurring' | 'maxRuns' | 'scheduleRule'>,
  from = Date.now(),
): number | null {
  if (isOneShotAutomation(automation)) return null;
  return computeAutomationNextRunAt(automation, from);
}
