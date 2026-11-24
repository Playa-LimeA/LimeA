/**
 * 定时任务调度纯逻辑：规则校验、结构化规则的下一次触发计算、间隔 carrier 归一化。
 * 不依赖 cron 库与宿主环境，数据库线程、应用服务与渲染层（下次运行预览）共用。
 * 调度语义移植自 ZCode（Apache-2.0），见仓库 NOTICE 的来源记录。
 */
import type {
  Automation,
  AutomationScheduleRule,
  AutomationScheduleRuleUnit,
} from '../contracts/automations.ts';

/** 非法自定义调度规则；规则必须先通过领域校验才能写入任务库。 */
export class InvalidAutomationScheduleRuleError extends Error {
  constructor(message: string) {
    super(`非法的定时任务调度规则：${message}`);
    this.name = 'InvalidAutomationScheduleRuleError';
  }
}

const MAX_MONTHLY_AUTOMATION_SCHEDULE_INTERVAL = 1_200;
const AUTOMATION_SCHEDULE_RULE_UNITS = new Set<AutomationScheduleRuleUnit>([
  'minute',
  'hourly',
  'daily',
  'weekly',
  'monthly',
  'yearly',
]);

function hasOnlyIntegersInRange(values: number[] | undefined, min: number, max: number): boolean {
  return Boolean(
    values?.length &&
    values.every((value) => Number.isInteger(value) && value >= min && value <= max),
  );
}

export function assertValidAutomationScheduleRule(rule: AutomationScheduleRule): void {
  if (!AUTOMATION_SCHEDULE_RULE_UNITS.has(rule.unit)) {
    throw new InvalidAutomationScheduleRuleError('unit 不受支持');
  }
  if (!Number.isInteger(rule.interval) || rule.interval < 1) {
    throw new InvalidAutomationScheduleRuleError('interval 必须是正整数');
  }
  if (rule.unit === 'monthly' && rule.interval > MAX_MONTHLY_AUTOMATION_SCHEDULE_INTERVAL) {
    throw new InvalidAutomationScheduleRuleError(
      `monthly interval 不能超过 ${MAX_MONTHLY_AUTOMATION_SCHEDULE_INTERVAL}`,
    );
  }
  if (!Number.isInteger(rule.hour) || rule.hour < 0 || rule.hour > 23) {
    throw new InvalidAutomationScheduleRuleError('hour 必须是 0-23 的整数');
  }
  if (!Number.isInteger(rule.minute) || rule.minute < 0 || rule.minute > 59) {
    throw new InvalidAutomationScheduleRuleError('minute 必须是 0-59 的整数');
  }
  if (
    rule.monthlyMode !== undefined &&
    rule.monthlyMode !== 'date' &&
    rule.monthlyMode !== 'weekday'
  ) {
    throw new InvalidAutomationScheduleRuleError('monthlyMode 不受支持');
  }
  if (rule.weekdays && !hasOnlyIntegersInRange(rule.weekdays, 0, 6)) {
    throw new InvalidAutomationScheduleRuleError('weekdays 必须是 0-6 的非空整数数组');
  }
  if (rule.unit === 'weekly' && !hasOnlyIntegersInRange(rule.weekdays, 0, 6)) {
    throw new InvalidAutomationScheduleRuleError('weekly 规则必须包含有效的 weekdays');
  }
  if (rule.unit === 'monthly') {
    if (rule.monthlyMode === 'weekday' && !hasOnlyIntegersInRange(rule.weekdays, 0, 6)) {
      throw new InvalidAutomationScheduleRuleError('monthly weekday 规则必须包含有效的 weekdays');
    }
    if (rule.monthlyMode !== 'weekday' && !hasOnlyIntegersInRange(rule.monthDays, 1, 31)) {
      throw new InvalidAutomationScheduleRuleError('monthly date 规则必须包含有效的 monthDays');
    }
  }
  if (rule.months && !hasOnlyIntegersInRange(rule.months, 1, 12)) {
    throw new InvalidAutomationScheduleRuleError('months 必须是 1-12 的非空整数数组');
  }
  if (rule.monthDays && !hasOnlyIntegersInRange(rule.monthDays, 1, 31)) {
    throw new InvalidAutomationScheduleRuleError('monthDays 必须是 1-31 的非空整数数组');
  }
}

/** 会话工具与表单共用的 interval carrier 配对、范围或互斥校验失败。 */
export class InvalidAutomationIntervalCarrierError extends Error {
  constructor(message: string) {
    super(`非法的自定义重复入参：${message}`);
    this.name = 'InvalidAutomationIntervalCarrierError';
  }
}

/**
 * 校验「每 N 单位」carrier。intervalUnit + interval 是受控输入，服务层必须再次校验，
 * 避免绕过契约后写入超出语义的间隔；carrier 与直传规则、一次性延迟互斥。
 */
export function assertValidAutomationIntervalCarrier(input: {
  intervalUnit?: AutomationScheduleRuleUnit | undefined;
  interval?: number | undefined;
  scheduleRule?: AutomationScheduleRule | null | undefined;
  relativeDelayMinutes?: number | undefined;
  cronExpr?: string | undefined;
  recurring?: boolean | undefined;
  maxRuns?: number | null | undefined;
}): void {
  const { intervalUnit, interval, scheduleRule, relativeDelayMinutes, recurring, maxRuns } = input;
  if ((intervalUnit === undefined) !== (interval === undefined)) {
    throw new InvalidAutomationIntervalCarrierError(
      'intervalUnit 与 interval 必须同时提交或同时省略',
    );
  }
  if (interval !== undefined && (!Number.isInteger(interval) || interval < 1)) {
    throw new InvalidAutomationIntervalCarrierError('interval 必须是正整数');
  }
  if (intervalUnit !== undefined && relativeDelayMinutes !== undefined) {
    throw new InvalidAutomationIntervalCarrierError(
      'intervalUnit 是周期 carrier，不能与一次性 relativeDelayMinutes 同时提交',
    );
  }
  if (intervalUnit !== undefined && scheduleRule !== undefined) {
    throw new InvalidAutomationIntervalCarrierError(
      'intervalUnit carrier 不能与直传 scheduleRule 同时提交',
    );
  }
  // carrier 与 cronExpr 可以共存：cron 只承载展示字段（时/分/星期），
  // 真实间隔由 carrier 携带并归一化为 scheduleRule。
  // carrier 的真实语义是无限循环；放行有限次会留下规则与生命周期相互矛盾的数据。
  if (intervalUnit !== undefined && recurring === false) {
    throw new InvalidAutomationIntervalCarrierError('intervalUnit carrier 必须使用 recurring=true');
  }
  if (intervalUnit !== undefined && typeof maxRuns === 'number') {
    throw new InvalidAutomationIntervalCarrierError(
      'intervalUnit carrier 不能与有限 maxRuns 同时提交',
    );
  }
}

/** 用于判断两条规则是否只是锚点不同（仅更新展示字段）。 */
export function scheduleRuleDefinition(rule: AutomationScheduleRule): string {
  return JSON.stringify([
    rule.unit,
    rule.interval,
    rule.hour,
    rule.minute,
    rule.weekdays ? [...rule.weekdays].sort((a, b) => a - b) : null,
    rule.monthDays ? [...rule.monthDays].sort((a, b) => a - b) : null,
    rule.months ? [...rule.months].sort((a, b) => a - b) : null,
    rule.monthlyMode ?? null,
  ]);
}

/** 一次性固定日历任务使用了刚刚过去、但已不能安全补执行的目标时间。 */
export class StaleOneShotAutomationScheduleError extends Error {
  constructor(targetAt: number) {
    super(
      `一次性定时任务的目标时间（${new Date(targetAt).toLocaleString()}）已过去；相对时间请使用 relativeDelayMinutes，绝对时间请确认未来时刻后重试`,
    );
    this.name = 'StaleOneShotAutomationScheduleError';
  }
}

/**
 * 纯一次性任务（非循环且至多执行一次）。相对延迟的语义是一个确定的目标时刻，
 * 不是间隔型重复规则：错过窗口后进入终态，不再从兼容规则推导新的执行承诺。
 */
export function isOneShotAutomation(
  automation: Pick<Automation, 'recurring' | 'maxRuns' | 'scheduleRule'>,
): boolean {
  return (
    !automation.recurring &&
    ((automation.maxRuns ?? 1) <= 1 || automation.scheduleRule?.once === true)
  );
}

/**
 * 将「几分钟后」收口为以服务端真实时钟为锚点的一次性规则。cronExpr 仅用于兼容展示，
 * 实际 nextRunAt 由带秒级 anchorAt 的 scheduleRule 计算，避免五段 cron 提前或延后一整分钟。
 */
export function buildRelativeDelaySchedule(
  delayMinutes: number,
  from = Date.now(),
): { cronExpr: string; scheduleRule: AutomationScheduleRule } {
  const target = new Date(from + delayMinutes * 60 * 1_000);
  return {
    cronExpr: `${target.getMinutes()} ${target.getHours()} ${target.getDate()} ${target.getMonth() + 1} *`,
    scheduleRule: {
      unit: 'minute',
      once: true,
      interval: delayMinutes,
      hour: target.getHours(),
      minute: target.getMinutes(),
      anchorAt: from,
    },
  };
}

function atTime(date: Date, hour: number, minute: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
}

function firstWeekdayOfMonth(year: number, month: number, weekday: number): Date {
  const first = new Date(year, month, 1);
  return new Date(year, month, 1 + ((weekday - first.getDay() + 7) % 7));
}

/** 自定义重复规则的下一次运行；所有计算都使用本地日历时间。 */
export function computeScheduleRuleNextRunAt(
  rule: AutomationScheduleRule,
  from = Date.now(),
): number | null {
  const interval = Math.max(1, Math.floor(rule.interval));
  const anchor = new Date(rule.anchorAt);

  if (rule.unit === 'minute') {
    const step = interval * 60 * 1_000;
    // 分钟间隔从创建/修改时刻开始，不能像 `*/N` cron 一样提前命中下一个墙钟刻度。
    // 始终从固定 anchor 推导还能避免调度晚派发后逐轮累积漂移。
    const steps = Math.max(1, Math.floor((from - rule.anchorAt) / step) + 1);
    return rule.anchorAt + steps * step;
  }

  if (rule.unit === 'hourly') {
    const base = new Date(anchor);
    base.setMinutes(rule.minute, 0, 0);
    const step = interval * 60 * 60 * 1_000;
    const steps = Math.max(0, Math.floor((from - base.getTime()) / step) + 1);
    return base.getTime() + steps * step;
  }

  if (rule.unit === 'daily') {
    for (let index = 0; index < 36_600; index += 1) {
      const date = new Date(
        anchor.getFullYear(),
        anchor.getMonth(),
        anchor.getDate() + index * interval,
      );
      const candidate = atTime(date, rule.hour, rule.minute).getTime();
      if (candidate > from) return candidate;
    }
    return null;
  }

  if (rule.unit === 'weekly') {
    const anchorWeek = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
    anchorWeek.setDate(anchorWeek.getDate() - ((anchorWeek.getDay() + 6) % 7));
    const dayOffsets = (rule.weekdays?.length ? rule.weekdays : [1])
      .map((weekday) => (weekday + 6) % 7)
      .sort((left, right) => left - right);
    for (let week = 0; week < 5_220; week += interval) {
      for (const dayOffset of dayOffsets) {
        const date = new Date(
          anchorWeek.getFullYear(),
          anchorWeek.getMonth(),
          anchorWeek.getDate() + week * 7 + dayOffset,
        );
        const candidate = atTime(date, rule.hour, rule.minute).getTime();
        if (candidate > from) return candidate;
      }
    }
    return null;
  }

  if (rule.unit === 'monthly') {
    // 1200 同时是合法月度间隔与搜索边界；包含边界才能计算 100 年后的下一轮。
    for (let offset = 0; offset <= 1_200; offset += interval) {
      const month = new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1);
      const candidates =
        rule.monthlyMode === 'weekday'
          ? [firstWeekdayOfMonth(month.getFullYear(), month.getMonth(), rule.weekdays?.[0] ?? 1)]
          : [...(rule.monthDays?.length ? rule.monthDays : [1])]
              .sort((left, right) => left - right)
              .map((day) => new Date(month.getFullYear(), month.getMonth(), day))
              .filter((date) => date.getMonth() === month.getMonth());
      for (const date of candidates) {
        const candidate = atTime(date, rule.hour, rule.minute).getTime();
        if (candidate > from) return candidate;
      }
    }
    return null;
  }

  // yearly：月份优先取 rule.months（1-12），缺省回退锚点月份；日期取 monthDays[0] 或锚点日。
  // 溢出守卫：如 2/30、非闰年 2/29 会滚到下个月，跳过该年避免误触发。
  const targetMonth =
    rule.months?.[0] != null ? (((rule.months[0] - 1) % 12) + 12) % 12 : anchor.getMonth();
  const targetDay = rule.monthDays?.[0] ?? anchor.getDate();
  for (let offset = 0; offset < 400; offset += interval) {
    const date = new Date(anchor.getFullYear() + offset, targetMonth, targetDay);
    if (date.getMonth() !== targetMonth) continue;
    const candidate = atTime(date, rule.hour, rule.minute).getTime();
    if (candidate > from) return candidate;
  }
  return null;
}

/**
 * 解析 cron 五段字段。只支持 5 段标准 cron（minute hour day-of-month month day-of-week）；
 * 范围字段按逗号分隔，通配段返回 undefined；失败回退 undefined，由调用方决定降级策略。
 */
function parseCronFields(cronExpr: string): {
  minute?: number | undefined;
  hour?: number | undefined;
  monthDays?: number[] | undefined;
  months?: number[] | undefined;
  weekdays?: number[] | undefined;
} {
  const parts = cronExpr.trim().split(/\s+/);
  const [minuteToken, hourToken, domToken, monthToken, dowToken] = parts;
  if (parts.length < 5 || minuteToken === undefined) return {};
  const parseSingle = (token: string): number | undefined => {
    if (token === '*' || token === '?') return undefined;
    const value = Number(token);
    return Number.isInteger(value) ? value : undefined;
  };
  // 范围字段支持逗号列表；忽略步长/序号表达式（如 "*/2"、"1#1"），这些场景走 carrier。
  const parseList = (token: string): number[] | undefined => {
    if (token === '*' || token === '?') return undefined;
    const values = token
      .split(',')
      .map((piece) => Number(piece))
      .filter((value) => Number.isInteger(value));
    return values.length > 0 ? values : undefined;
  };
  return {
    minute: parseSingle(minuteToken),
    hour: hourToken === undefined ? undefined : parseSingle(hourToken),
    monthDays: domToken === undefined ? undefined : parseList(domToken),
    months: monthToken === undefined ? undefined : parseList(monthToken),
    weekdays: dowToken === undefined ? undefined : parseList(dowToken),
  };
}

/**
 * 「每 N 单位」carrier 归一化为权威 scheduleRule。cron 各字段有步长上限
 * （minute 59、hour 24、day-of-month 31、month 12），「每 50 小时」「每 13 个月」
 * 无法用五段 cron 直接表达；真实间隔由 carrier 携带，cronExpr 仅作合法兼容展示。
 * 本函数把兼容 cron 各字段解析成规则所需的字段，anchorAt 由调用方传入真实创建/修改时刻。
 */
export function buildIntervalScheduleRule(
  intervalUnit: AutomationScheduleRuleUnit,
  interval: number,
  cronExpr: string,
  anchorAt: number,
): AutomationScheduleRule {
  const fields = parseCronFields(cronExpr);
  const anchor = new Date(anchorAt);
  const minute = fields.minute ?? anchor.getMinutes();
  const hour = fields.hour ?? anchor.getHours();
  const monthDays = fields.monthDays ?? [anchor.getDate()];
  const months = fields.months ?? [anchor.getMonth() + 1];
  const weekdays = fields.weekdays ?? [1];

  switch (intervalUnit) {
    case 'minute':
      // 分钟间隔调度完全以 anchorAt 推进，hour/minute 仅作展示。
      return {
        unit: 'minute',
        interval,
        hour: anchor.getHours(),
        minute: anchor.getMinutes(),
        anchorAt,
      };
    case 'hourly':
      // hourly 分支只用 rule.minute 对齐分钟；hour 不参与计算。
      return { unit: 'hourly', interval, hour: 0, minute, anchorAt };
    case 'daily':
      return { unit: 'daily', interval, hour, minute, anchorAt };
    case 'weekly':
      return { unit: 'weekly', interval, hour, minute, weekdays, anchorAt };
    case 'monthly':
      return { unit: 'monthly', interval, hour, minute, monthDays, monthlyMode: 'date', anchorAt };
    case 'yearly':
      return { unit: 'yearly', interval, hour, minute, months, monthDays, anchorAt };
    default: {
      // 无效 unit 必须在归一化层拒绝，避免静默生成错误规则后写入数据库。
      const exhaustive: never = intervalUnit;
      throw new Error(`Unsupported intervalUnit: ${String(exhaustive)}`);
    }
  }
}

/** 将「每 N 分钟」的 cron 展示表达式识别为带创建时刻锚点的产品调度规则。 */
export function inferMinuteIntervalScheduleRule(
  cronExpr: string,
  anchorAt: number,
): AutomationScheduleRule | undefined {
  const match = /^\*\/([1-9]\d*)\s+\*\s+\*\s+\*\s+\*$/.exec(cronExpr.trim());
  if (!match) return undefined;
  return {
    unit: 'minute',
    interval: Number(match[1]),
    hour: new Date(anchorAt).getHours(),
    minute: new Date(anchorAt).getMinutes(),
    anchorAt,
  };
}
