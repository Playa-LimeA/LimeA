import { z } from 'zod';

/**
 * 剧本包 script.json（格式版本 1）的结构与引用校验。纯函数，不读文件。
 * 设计见 docs/games/mystery-script-design.md 第 3 节。
 */

export const SCRIPT_FORMAT = 1;
export const SCRIPT_JSON_MAX_BYTES = 2 * 1024 * 1024;

const ident = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const assetPath = z
  .string()
  .regex(/^assets\/[a-zA-Z0-9._/-]{1,200}\.(webp|png|jpe?g)$/)
  .refine((value) => !value.split('/').some((part) => part === '..' || part === '.' || !part), {
    message: 'invalid asset path',
  });
const textKey = ident;
const shortText = (max: number) => z.string().min(1).max(max);

/** 条件只用声明式写法；all 用来组合多个条件。 */
export type ScriptCondition =
  | { act: string }
  | { after: string }
  | { clue: string }
  | { choice: Record<string, string> }
  | { all: ScriptCondition[] };

const conditionSchema: z.ZodType<ScriptCondition> = z.lazy(() =>
  z.union([
    z.strictObject({ act: ident }),
    z.strictObject({ after: ident }),
    z.strictObject({ clue: ident }),
    z.strictObject({ choice: z.record(ident, ident) }),
    z.strictObject({ all: z.array(conditionSchema).min(1).max(8) }),
  ]),
);

const holdSchema = z.strictObject({
  id: ident,
  text: shortText(1000),
  keywords: z.array(z.string().min(2).max(24)).max(16).default([]),
  /** 到这个条件满足后就不用再守。 */
  until: conditionSchema.optional(),
});

const fragmentSchema = z.strictObject({
  id: ident,
  unlock: conditionSchema,
  title: shortText(80),
  text: z.string().min(1).max(40_000),
  guide: z
    .strictObject({
      advice: z.string().max(2000).optional(),
      hold: z.array(holdSchema).max(12).default([]),
    })
    .optional(),
});

const roleSchema = z.strictObject({
  id: ident,
  name: shortText(24),
  gender: z.enum(['female', 'male', 'any']).default('any'),
  summary: shortText(200),
  portrait: assetPath.optional(),
  book: z.array(fragmentSchema).min(1).max(40),
});

const clueSchema = z.strictObject({
  id: ident,
  title: shortText(80),
  text: z.string().min(1).max(4000),
  /** 往幕线索在提示词里的一句要点；没有时取全文开头。 */
  brief: z.string().max(200).optional(),
  image: assetPath.optional(),
});

const nudgeSchema = z.strictObject({
  id: ident,
  when: z.union([
    z.strictObject({ silentLines: z.number().int().min(1).max(20) }),
    z.strictObject({ stepStart: z.literal(true) }),
  ]),
  text: shortText(600),
  /** 台词点名的人物，由他优先回应。 */
  address: ident.optional(),
});

const performActionSchema = z.union([
  z.strictObject({ recite: z.strictObject({ role: ident, text: textKey }) }),
  z.strictObject({ show: z.array(ident).min(1).max(12) }),
  z.strictObject({ pause: z.number().int().min(1).max(60) }),
]);

const stepSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('read'), id: ident, title: shortText(60).optional() }),
  z.strictObject({
    type: z.literal('narrate'),
    id: ident,
    text: textKey,
    title: shortText(60).optional(),
  }),
  z.strictObject({
    type: z.literal('clues'),
    id: ident,
    clues: z.array(ident).min(1).max(40),
    title: shortText(60).optional(),
  }),
  z.strictObject({
    type: z.literal('discuss'),
    id: ident,
    title: shortText(60).optional(),
    maxLines: z.number().int().min(4).max(120),
    nudges: z.array(ident).max(8).default([]),
  }),
  z.strictObject({
    type: z.literal('round'),
    id: ident,
    title: shortText(60).optional(),
    /** 轮流发言的话题，例如自我介绍要说些什么。 */
    topic: shortText(200),
  }),
  z.strictObject({
    type: z.literal('groups'),
    id: ident,
    title: shortText(60).optional(),
    /** 组数（随机分组），或者写死每组的人物编号。 */
    groups: z.union([z.number().int().min(2).max(4), z.array(z.array(ident).min(2)).min(2).max(4)]),
    maxLines: z.number().int().min(4).max(60),
    report: z.boolean().default(true),
  }),
  z.strictObject({
    type: z.literal('perform'),
    id: ident,
    title: shortText(60).optional(),
    actions: z.array(performActionSchema).min(1).max(12),
  }),
  z.strictObject({ type: z.literal('choice'), id: ident, title: shortText(60).optional() }),
  z.strictObject({ type: z.literal('ending'), id: ident, title: shortText(60).optional() }),
]);

/** 格式里保留、本版本引擎还不支持的环节类型。 */
export const RESERVED_STEP_TYPES = ['search', 'vote', 'quiz', 'private'] as const;

const choiceSchema = z.strictObject({
  role: ident,
  prompt: shortText(600),
  options: z
    .array(z.strictObject({ id: ident, text: shortText(300) }))
    .min(2)
    .max(4),
  noteMaxChars: z.number().int().min(0).max(120).default(30),
});

const endingSchema = z.strictObject({
  id: ident,
  title: shortText(60).optional(),
  variants: z
    .array(z.strictObject({ when: conditionSchema.optional(), text: textKey }))
    .min(1)
    .max(16),
});

export const scriptSchema = z.strictObject({
  format: z.literal(SCRIPT_FORMAT),
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  title: shortText(80),
  author: shortText(80),
  credits: z.string().max(400).optional(),
  summary: shortText(600),
  rating: z.enum(['general', 'teen', 'adult']),
  contentWarning: z.string().max(1200).optional(),
  durationMinutes: z
    .tuple([z.number().int().min(10), z.number().int().max(600)])
    .transform((value): [number, number] => [value[0], value[1]]),
  cover: assetPath.optional(),
  host: z.strictObject({ name: shortText(24), portrait: assetPath.optional() }),
  roles: z.array(roleSchema).min(2).max(8),
  clues: z.array(clueSchema).max(200).default([]),
  texts: z.record(textKey, z.string().min(1).max(40_000)),
  flow: z
    .array(
      z.strictObject({
        id: ident,
        title: shortText(60),
        steps: z.array(stepSchema).min(1).max(30),
      }),
    )
    .min(1)
    .max(8),
  nudges: z.array(nudgeSchema).max(60).default([]),
  choices: z.array(choiceSchema).max(8).default([]),
  endings: z.array(endingSchema).max(8).default([]),
  epilogue: textKey.optional(),
});

export type ScriptData = z.infer<typeof scriptSchema>;
export type ScriptRole = ScriptData['roles'][number];
export type ScriptFragment = ScriptRole['book'][number];
export type ScriptHold = NonNullable<ScriptFragment['guide']>['hold'][number];
export type ScriptClue = ScriptData['clues'][number];
export type ScriptStep = ScriptData['flow'][number]['steps'][number];
export type ScriptNudge = ScriptData['nudges'][number];
export type ScriptChoice = ScriptData['choices'][number];

export class ScriptFormatError extends Error {
  readonly code: 'script-invalid' | 'script-needs-newer-app';
  constructor(code: ScriptFormatError['code'], detail: string) {
    super(detail);
    this.code = code;
  }
}

/** 解析并校验剧本；assets 是包内实际存在的文件路径。失败时抛 ScriptFormatError。 */
export function parseScript(raw: unknown, assets: ReadonlySet<string>): ScriptData {
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    if ('ui' in record)
      throw new ScriptFormatError('script-needs-newer-app', '剧本需要自定义界面支持');
    if (typeof record.format === 'number' && record.format > SCRIPT_FORMAT)
      throw new ScriptFormatError('script-needs-newer-app', `剧本格式版本 ${record.format}`);
    const flow = Array.isArray(record.flow) ? record.flow : [];
    for (const act of flow) {
      const steps = (act as { steps?: unknown }).steps;
      for (const step of Array.isArray(steps) ? steps : []) {
        const type = (step as { type?: unknown }).type;
        if ((RESERVED_STEP_TYPES as readonly unknown[]).includes(type))
          throw new ScriptFormatError('script-needs-newer-app', `环节类型 ${String(type)}`);
      }
    }
  }
  const parsed = scriptSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new ScriptFormatError('script-invalid', `${issue.path.join('.')}: ${issue.message}`);
  }
  checkReferences(parsed.data, assets);
  return parsed.data;
}

function checkReferences(script: ScriptData, assets: ReadonlySet<string>): void {
  const fail = (detail: string): never => {
    throw new ScriptFormatError('script-invalid', detail);
  };
  const unique = (label: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const value of ids) {
      if (seen.has(value)) fail(`${label} 重复：${value}`);
      seen.add(value);
    }
    return seen;
  };
  const roles = unique(
    '人物',
    script.roles.map((role) => role.id),
  );
  const clues = unique(
    '线索',
    script.clues.map((clue) => clue.id),
  );
  const acts = unique(
    '幕',
    script.flow.map((act) => act.id),
  );
  const allSteps = script.flow.flatMap((act) => act.steps);
  unique('环节', [...acts, ...allSteps.map((step) => step.id)]);
  unique(
    '片段',
    script.roles.flatMap((role) => role.book.map((fragment) => fragment.id)),
  );
  const nudges = unique(
    '扶车',
    script.nudges.map((nudge) => nudge.id),
  );
  const texts = new Set(Object.keys(script.texts));
  const stepOrder = new Map<string, number>();
  const actOrder = new Map<string, number>();
  let order = 0;
  script.flow.forEach((act, actIndex) => {
    actOrder.set(act.id, actIndex);
    for (const step of act.steps) stepOrder.set(step.id, order++);
  });
  const asset = (path: string | undefined) => {
    if (path !== undefined && !assets.has(path)) fail(`缺少图片：${path}`);
  };
  const text = (key: string) => {
    if (!texts.has(key)) fail(`缺少文本：${key}`);
  };
  const choiceOptions = new Map(
    script.choices.map((choice) => [choice.role, new Set(choice.options.map((item) => item.id))]),
  );
  /** 条件只能引用存在的对象；引用环节时必须位于 beforeStep 之前（beforeStep 为空表示不限）。 */
  const condition = (value: ScriptCondition, beforeStep: number | null, where: string) => {
    if ('all' in value) {
      for (const item of value.all) condition(item, beforeStep, where);
      return;
    }
    if ('act' in value) {
      if (!actOrder.has(value.act)) fail(`${where} 引用了不存在的幕：${value.act}`);
      return;
    }
    if ('after' in value) {
      const at = stepOrder.get(value.after);
      if (at === undefined) fail(`${where} 引用了不存在的环节：${value.after}`);
      if (beforeStep !== null && at! >= beforeStep)
        fail(`${where} 引用的环节 ${value.after} 不在它之前`);
      return;
    }
    if ('clue' in value) {
      if (!clues.has(value.clue)) fail(`${where} 引用了不存在的线索：${value.clue}`);
      return;
    }
    for (const [role, option] of Object.entries(value.choice)) {
      if (!choiceOptions.get(role)?.has(option))
        fail(`${where} 引用了不存在的抉择 ${role}=${option}`);
    }
  };

  asset(script.cover);
  asset(script.host.portrait);
  for (const role of script.roles) {
    asset(role.portrait);
    if (
      !role.book.some(
        (fragment) => 'act' in fragment.unlock && actOrder.get(fragment.unlock.act) === 0,
      )
    )
      fail(`人物 ${role.id} 没有第一幕就能读的片段`);
    for (const fragment of role.book) {
      condition(fragment.unlock, null, `片段 ${fragment.id}`);
      for (const hold of fragment.guide?.hold ?? [])
        if (hold.until) condition(hold.until, null, `暴露点 ${hold.id}`);
    }
  }
  for (const clue of script.clues) asset(clue.image);
  for (const nudge of script.nudges)
    if (nudge.address && !roles.has(nudge.address)) fail(`扶车 ${nudge.id} 点名了不存在的人物`);

  let hasChoice = false;
  let hasEnding = false;
  for (const step of allSteps) {
    const at = stepOrder.get(step.id)!;
    switch (step.type) {
      case 'narrate':
        text(step.text);
        break;
      case 'clues':
        for (const id of step.clues)
          if (!clues.has(id)) fail(`环节 ${step.id} 引用了不存在的线索：${id}`);
        break;
      case 'discuss':
        for (const id of step.nudges)
          if (!nudges.has(id)) fail(`环节 ${step.id} 引用了不存在的扶车：${id}`);
        break;
      case 'groups':
        if (Array.isArray(step.groups)) {
          const listed = step.groups.flat();
          if (new Set(listed).size !== listed.length || listed.length !== roles.size)
            fail(`环节 ${step.id} 的分组必须恰好包含每个人物一次`);
          for (const id of listed) if (!roles.has(id)) fail(`环节 ${step.id} 分组里有不存在的人物`);
        } else if (step.groups * 2 > roles.size) fail(`环节 ${step.id} 组数太多，每组至少两人`);
        break;
      case 'perform':
        for (const action of step.actions) {
          if ('recite' in action) {
            if (!roles.has(action.recite.role)) fail(`环节 ${step.id} 的朗读者不存在`);
            text(action.recite.text);
          }
          if ('show' in action)
            for (const id of action.show)
              if (!clues.has(id)) fail(`环节 ${step.id} 展示了不存在的线索`);
        }
        break;
      case 'choice':
        hasChoice = true;
        break;
      case 'ending':
        if (!hasChoice && script.endings.some((ending) => ending.variants.some((v) => v.when)))
          fail('带条件的结局必须在抉择环节之后');
        hasEnding = true;
        break;
    }
    void at;
  }
  if (hasChoice) {
    if (script.choices.length !== roles.size) fail('抉择环节要求每个人物都有一组选项');
    for (const choice of script.choices)
      if (!roles.has(choice.role)) fail(`抉择引用了不存在的人物`);
  }
  if (hasEnding) {
    for (const ending of script.endings)
      for (const variant of ending.variants) {
        text(variant.text);
        if (variant.when) condition(variant.when, null, `结局 ${ending.id}`);
      }
    if (script.epilogue) text(script.epilogue);
  }
}

/** 剧本库目录（scenarios/catalog.json）版本 1。 */
export const scriptCatalogSchema = z.strictObject({
  version: z.literal(1),
  scripts: z
    .array(
      z.strictObject({
        id: scriptSchema.shape.id,
        title: shortText(80),
        author: shortText(80),
        summary: shortText(600),
        version: scriptSchema.shape.version,
        format: z.number().int().positive(),
        players: z.number().int().min(2).max(8),
        genders: z.strictObject({
          female: z.number().int().min(0),
          male: z.number().int().min(0),
          any: z.number().int().min(0),
        }),
        durationMinutes: scriptSchema.shape.durationMinutes,
        rating: scriptSchema.shape.rating,
        archive: z.string().regex(/^scenarios\/[a-z0-9._/-]{1,200}\.limea-script$/),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        cover: z
          .strictObject({
            path: z.string().regex(/^scenarios\/[a-z0-9._/-]{1,200}\.webp$/),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
          })
          .optional(),
      }),
    )
    .max(500),
});
export type ScriptCatalog = z.infer<typeof scriptCatalogSchema>;
export type ScriptCatalogEntry = ScriptCatalog['scripts'][number];
