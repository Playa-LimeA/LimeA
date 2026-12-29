import { z } from 'zod';
import type { Judgement } from './judgements.ts';

export const worldModelSchema = z.strictObject({
  profileId: z.string().trim().min(1).max(128),
  offeringId: z.string().trim().min(1).max(256),
});

/** null 表示不限，0 表示暂停。调用记录始终独立累计。 */
export const callLimitSchema = z.number().int().nonnegative().nullable();
export const defaultSpeechCallLimit = 5;
export const maxSpeechCallLimit = 20;
export const speechCallLimitSchema = z.number().int().min(1).max(maxSpeechCallLimit);

/** 首答占一次。点名、转交给同事另起一次发言，只受剩余累计额度约束。 */
export function speechFollowups(spare: number, limit = defaultSpeechCallLimit) {
  return Math.min(spare, Math.min(limit, maxSpeechCallLimit) - 1);
}

const limits = z.strictObject({
  team: callLimitSchema,
  world: callLimitSchema,
  site: callLimitSchema,
  daily: callLimitSchema.optional(),
});
export const directorCommand = z.strictObject({
  kind: z.literal('director'),
  model: worldModelSchema.nullable(),
  callLimit: callLimitSchema.optional(),
  speechCallLimit: speechCallLimitSchema.optional(),
  limits,
});
export type DirectorCommand = z.infer<typeof directorCommand>;
export type Quota = DirectorCommand['limits'];
export type CallGroup = 'team' | 'world' | 'site';
export type Usage = Record<CallGroup | 'today', number>;
export type Director = {
  model: DirectorCommand['model'];
  label: string;
  speechCallLimit?: number;
  limits: Quota;
  judgements: Judgement[];
};
function unlimited() {
  return { team: null, world: null, site: null, daily: null };
}
export function initialDirector(
  model: Director['model'] = null,
  label = '',
  speechCallLimit = defaultSpeechCallLimit,
): Director {
  return { model, label, speechCallLimit, limits: unlimited(), judgements: [] };
}

type BudgetState = { callLimit?: number | null; director?: Director };
/** 原第四版只能保存固定分配。只在读取旧格式时识别默认值，不改写存档。 */
export function callSettings(state: BudgetState) {
  const q = state.director?.limits;
  if (
    q &&
    state.callLimit === undefined &&
    q.daily === undefined &&
    q.team != null &&
    q.world != null &&
    q.site != null
  ) {
    if (q.team === 60 && q.world === 45 && q.site === 15)
      return { callLimit: null, limits: unlimited() };
    return { callLimit: q.team + q.world + q.site, limits: { ...q, daily: 3 } };
  }
  return {
    callLimit: state.callLimit ?? null,
    limits: q ? { ...q, daily: q.daily ?? null } : unlimited(),
  };
}

export function validLimit(value: number | null, used: number) {
  return value === null || (Number.isSafeInteger(value) && (value === 0 || value >= used));
}

/** 无上限只用于内部比较，传给单次工具循环时仍要按发言上限截断。 */
export function callsLeft(
  state: BudgetState,
  calls: number,
  usage: Usage | undefined,
  group: CallGroup,
) {
  const { callLimit, limits } = callSettings(state);
  const total = (callLimit ?? Infinity) - calls;
  if (!state.director || !usage) return Math.max(0, total);
  return Math.max(
    0,
    Math.min(
      total,
      (limits[group] ?? Infinity) - usage[group],
      group === 'world' ? (limits.daily ?? Infinity) - usage.today : Infinity,
    ),
  );
}
