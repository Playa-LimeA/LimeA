import type { ModelMessage } from 'ai';
import { z } from 'zod';
import { abortable } from '../../shared/abortable.ts';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';
import {
  MAX_TOWN_EVENT_RECENT_COUNT,
  MAX_TOWN_EVENT_RECENT_LENGTH,
} from '../../shared/contracts/town-events.ts';

const recentEventsSchema = z.array(z.string());

function parseRecentEvents(raw: unknown): string[] | undefined {
  const parsed = recentEventsSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const items = parsed.data
    .map((entry) => entry.replace(/\s+/g, ' ').trim())
    .filter((entry) => entry.length > 0)
    .slice(0, MAX_TOWN_EVENT_RECENT_COUNT)
    .map((entry) => {
      const chars = [...entry];
      return chars.length <= MAX_TOWN_EVENT_RECENT_LENGTH
        ? entry
        : chars.slice(0, MAX_TOWN_EVENT_RECENT_LENGTH).join('').trim();
    })
    .filter((entry) => entry.length > 0);
  return items.length > 0 ? items : undefined;
}

const scenes = {
  home: ['家', 'Home'],
  street_corner: ['街角', 'Street corner'],
  cafe: ['咖啡厅', 'Café'],
  park: ['公园', 'Park'],
  bakery: ['面包店', 'Bakery'],
  shop: ['家具店', 'Furniture shop'],
  supermarket: ['超市', 'Supermarket'],
} as const;

const sceneId = z.custom<keyof typeof scenes>(
  (value) => typeof value === 'string' && Object.hasOwn(scenes, value),
);
const snapshot = z.strictObject({
  scene: sceneId,
  point: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  activity: z.enum([
    'idle',
    'walking',
    'crossing',
    'browsing_produce',
    'watching_water',
    'browsing_cafe',
    'having_breakfast',
    'watching_tv',
    'sleeping',
    'resting_sofa',
    'watching_street',
    'using_computer',
    'browsing_bread',
    'browsing_furniture',
  ]),
  destination: sceneId.optional(),
  updatedAt: z.int().nonnegative(),
  residentGeneration: z.int().positive().optional(),
  paused: z.boolean().optional(),
  recentEvents: z
    .array(z.string().min(1).max(MAX_TOWN_EVENT_RECENT_LENGTH))
    .max(MAX_TOWN_EVENT_RECENT_COUNT)
    .optional(),
});

export type TownPromptState = z.infer<typeof snapshot>;
const maxMovingAgeMs = 15_000;
const activityStops = {
  browsing_produce: {
    scene: 'supermarket',
    point: 'browse_produce',
    area: ['生鲜区', 'Produce section'],
  },
  watching_water: { scene: 'park', point: 'park_lookout', area: ['木平台', 'Pond lookout'] },
  browsing_cafe: { scene: 'cafe', point: 'order_at_counter', area: ['吧台', 'Counter'] },
  having_breakfast: { scene: 'home', point: 'home_breakfast', area: ['餐桌', 'Dining table'] },
  watching_tv: { scene: 'home', point: 'home_sofa', area: ['客厅', 'Living room'] },
  sleeping: { scene: 'home', point: 'home_bed', area: ['卧室', 'Bedroom'] },
  resting_sofa: { scene: 'home', point: 'home_sofa', area: ['客厅', 'Living room'] },
  watching_street: { scene: 'home', point: 'home_balcony', area: ['阳台', 'Balcony'] },
  using_computer: { scene: 'home', point: 'home_computer', area: ['电竞房', 'Gaming room'] },
  browsing_bread: { scene: 'bakery', point: 'browse_bread', area: ['展示柜', 'Display counter'] },
  browsing_furniture: { scene: 'shop', point: 'shop_sofa', area: ['沙发展区', 'Sofa display'] },
} as const;

export async function readTownPromptState(
  read: () => Promise<unknown>,
  options?: { includeRecentEvents?: boolean },
): Promise<TownPromptState | null> {
  try {
    const raw = await abortable(read(), AbortSignal.timeout(300));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { recentEvents: rawRecentEvents, ...restRaw } = raw as Record<string, unknown>;
    const recentEvents = options?.includeRecentEvents
      ? parseRecentEvents(rawRecentEvents)
      : undefined;
    const parsed = snapshot.safeParse({
      ...restRaw,
      ...(recentEvents ? { recentEvents } : {}),
    });
    if (!parsed.success) return null;
    const state = parsed.data;
    if (state.activity === 'crossing' && state.scene !== 'street_corner') return null;
    const stop =
      state.activity in activityStops
        ? activityStops[state.activity as keyof typeof activityStops]
        : null;
    if (stop && (state.scene !== stop.scene || state.point !== stop.point)) return null;
    if (
      !state.paused &&
      (state.activity === 'walking' || state.activity === 'crossing') &&
      Date.now() - state.updatedAt > maxMovingAgeMs
    ) {
      const { destination: _destination, ...rest } = state;
      return { ...rest, activity: 'idle' };
    }
    return state;
  } catch {
    return null;
  }
}

export function townSystemInstruction(language: ToolPromptLanguage): string {
  return language === 'zh-CN'
    ? '你在 LimeA 小镇有自己的日常。用户问你现在在哪、在做什么时，以本轮提供的「当前小镇状态」为准，用你自己的语气自然回答。若本轮有小镇工具，可以查询住客状态，也可以在决定出发时安排自己的行程。请按工具回执区分已安排、在路上和已到达。状态暂时未同步时，可以如实说明。'
    : 'You have a daily life in LimeA Town. When asked where you are or what you are doing, answer naturally in your own voice using this turn’s current town state. When town tools are available, you can check residents or arrange your own activity once you decide to go. Follow the tool result to distinguish an arranged trip, travel in progress, and arrival. If your state is unavailable, say so.';
}

export function townStateMessage(
  state: TownPromptState,
  language: ToolPromptLanguage,
): ModelMessage {
  const zh = language === 'zh-CN';
  const place = scenes[state.scene][zh ? 0 : 1];
  const destination = state.destination ? scenes[state.destination][zh ? 0 : 1] : null;
  const crosswalk = state.activity === 'crossing';
  const stop = Object.values(activityStops).find(
    ({ scene, point }) => scene === state.scene && point === state.point,
  );
  const area = crosswalk ? (zh ? '斑马线' : 'Crosswalk') : stop?.area[zh ? 0 : 1];
  const walking = state.activity === 'walking' || crosswalk;
  const atHome = state.scene === 'home' && state.point === 'home_idle';
  const actions = {
    idle: atHome
      ? zh
        ? '在家歇一会儿'
        : 'Taking a break at home'
      : zh
        ? '在这里停留'
        : 'Staying here',
    walking:
      state.scene === 'home' && state.destination === 'home'
        ? zh
          ? '正在家里走动'
          : 'Walking around at home'
        : zh
          ? '正在走路'
          : 'Walking',
    crossing: zh ? '正在过街' : 'Crossing the street',
    browsing_produce: zh ? '正在逛生鲜区' : 'Browsing the produce section',
    watching_water: zh ? '在水边看看' : 'Watching the pond',
    browsing_cafe: zh ? '在咖啡厅吧台边看看' : 'Looking around by the café counter',
    having_breakfast: zh ? '正在吃早餐' : 'Having breakfast',
    watching_tv: zh ? '在沙发上看电视' : 'Watching TV on the sofa',
    sleeping: zh ? '正在睡觉' : 'Sleeping',
    resting_sofa: zh ? '在沙发上休息' : 'Resting on the sofa',
    watching_street: zh ? '在阳台看街景' : 'Watching the street from the balcony',
    using_computer: zh ? '在电竞桌前用电脑' : 'Using the computer',
    browsing_bread: zh ? '在面包店看今天的面包' : 'Looking at the bread on display',
    browsing_furniture: zh ? '在家具店看沙发样品' : 'Looking at sofas in the furniture shop',
  };
  const recentLines = state.recentEvents?.length
    ? [
        zh ? '近期小镇见闻：' : 'Recent town events:',
        ...state.recentEvents.map((item) => `- ${item}`),
      ]
    : [];
  const lines = zh
    ? [
        '【当前小镇状态】',
        `地点：${place}${area ? ' · ' + area : ''}`,
        `动作：${actions[state.activity]}`,
        `阶段：${state.paused ? '已暂停' : walking ? '在路上' : '已到达'}`,
        ...(walking && destination && destination !== place ? [`目的地：${destination}`] : []),
        ...recentLines,
      ]
    : [
        '[Current Town State]',
        `Location: ${place}${area ? ' · ' + area : ''}`,
        `Activity: ${actions[state.activity]}`,
        `Phase: ${state.paused ? 'Paused' : walking ? 'On the way' : 'Arrived'}`,
        ...(walking && destination && destination !== place ? [`Destination: ${destination}`] : []),
        ...recentLines,
      ];
  return { role: 'user', content: lines.join('\n') };
}
