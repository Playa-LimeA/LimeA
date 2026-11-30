import type { ModelMessage } from 'ai';
import { z } from 'zod';
import { abortable } from '../../shared/abortable.ts';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';
import {
  MAX_TOWN_EVENT_RECENT_COUNT,
  MAX_TOWN_EVENT_RECENT_LENGTH,
} from '../../shared/contracts/town-events.ts';

const scenes = {
  home: ['家', 'Home'],
  street_corner: ['街角', 'Street corner'],
  cafe: ['咖啡厅', 'Café'],
  park: ['公园', 'Park'],
  bakery: ['面包店', 'Bakery'],
  shop: ['家具店', 'Furniture shop'],
  supermarket: ['超市', 'Supermarket'],
  amusement_park: ['游乐园', 'Amusement Park'],
  arcade: ['电玩城', 'Arcade'],
  cinema: ['晚风影院', 'Breeze Cinema'],
  clinic: ['诊所', 'Clinic'],
  collectibles_shop: ['谷子店', 'Collectibles Shop'],
  community_hall: ['社区活动馆', 'Community Hall'],
  community_reading_house: ['社区书屋', 'Community Reading House'],
  convenience_store: ['便利店', 'Convenience Store'],
  east_junction: ['东街口', 'East Junction'],
  electronics_store: ['数码店', 'Electronics Store'],
  entertainment_street: ['潮玩娱乐街', 'Entertainment Street'],
  flower_shop: ['花店', 'Florist'],
  gym: ['健身房', 'Gym'],
  main_street: ['小镇主街', 'Main Street'],
  pet_store: ['宠物店与领养小院', 'Pet Shop and Adoption Yard'],
  restaurant: ['小镇餐馆', 'Town Restaurant'],
  river_crossing: ['跨河大桥与南岸街角', 'River Bridge and South Bank'],
  riverside_plaza: ['滨河广场', 'Riverside Plaza'],
  shade_walk: ['树荫步道', 'Shaded Walk'],
} as const;

const crossingScenes = new Set<keyof typeof scenes>([
  'street_corner',
  'main_street',
  'east_junction',
  'entertainment_street',
  'river_crossing',
]);

type LocalizedLabels = readonly [string, string];

const activityStops = {
  browsing_produce: {
    scene: 'supermarket',
    point: 'browse_produce',
    area: ['生鲜区', 'Produce section'],
    name: ['正在逛生鲜区', 'Browsing the produce section'],
  },
  watching_water: {
    scene: 'park',
    point: 'park_lookout',
    area: ['木平台', 'Pond lookout'],
    name: ['在水边看看', 'Watching the pond'],
  },
  browsing_cafe: {
    scene: 'cafe',
    point: 'order_at_counter',
    area: ['吧台', 'Counter'],
    name: ['在咖啡厅吧台边看看', 'Looking around by the café counter'],
  },
  having_breakfast: {
    scene: 'home',
    point: 'home_breakfast',
    area: ['餐桌', 'Dining table'],
    name: ['正在吃早餐', 'Having breakfast'],
  },
  watching_tv: {
    scene: 'home',
    point: 'home_sofa',
    area: ['客厅', 'Living room'],
    name: ['在沙发上看电视', 'Watching TV on the sofa'],
  },
  sleeping: {
    scene: 'home',
    point: 'home_bed',
    area: ['卧室', 'Bedroom'],
    name: ['正在睡觉', 'Sleeping'],
  },
  resting_sofa: {
    scene: 'home',
    point: 'home_sofa',
    area: ['客厅', 'Living room'],
    name: ['在沙发上休息', 'Resting on the sofa'],
  },
  watching_street: {
    scene: 'home',
    point: 'home_balcony',
    area: ['阳台', 'Balcony'],
    name: ['在阳台看街景', 'Watching the street from the balcony'],
  },
  using_computer: {
    scene: 'home',
    point: 'home_computer',
    area: ['电竞房', 'Gaming room'],
    name: ['在电竞桌前用电脑', 'Using the computer'],
  },
  browsing_bread: {
    scene: 'bakery',
    point: 'browse_bread',
    area: ['展示柜', 'Display counter'],
    name: ['在面包店看今天的面包', 'Looking at the bread on display'],
  },
  browsing_furniture: {
    scene: 'shop',
    point: 'shop_sofa',
    area: ['沙发展区', 'Sofa display'],
    name: ['在家具店看沙发样品', 'Looking at sofas in the furniture shop'],
  },
  main_street_wait: {
    scene: 'main_street',
    point: 'main_street_bakery_terrace',
    area: ['面包店外摆', 'Bakery terrace'],
    name: ['在主街外摆休息', 'Taking a break on Main Street'],
  },
  bus_waiting: {
    scene: 'east_junction',
    point: 'bus_wait',
    area: ['公交站', 'Bus stop'],
    name: ['在公交站等车', 'Waiting for the bus'],
  },
  exploring_entertainment_street: {
    scene: 'entertainment_street',
    point: 'arcade_walk',
    area: ['电玩城门外', 'Outside the arcade'],
    name: ['逛潮玩娱乐街', 'Exploring Entertainment Street'],
  },
  watching_river: {
    scene: 'river_crossing',
    point: 'bridge_view_east',
    area: ['东侧人行道', 'East sidewalk'],
    name: ['在桥上看河', 'Watching the river from the bridge'],
  },
  visiting_river_dock: {
    scene: 'river_crossing',
    point: 'to_small_pier',
    area: ['小码头', 'Dock'],
    name: ['到小码头散步', 'Walking by the dock'],
  },
  watching_ferris_wheel: {
    scene: 'amusement_park',
    point: 'ferris_overlook',
    area: ['摩天轮步道', 'Ferris wheel path'],
    name: ['在游乐园看摩天轮', 'Watching the Ferris wheel'],
  },
  playing_arcade: {
    scene: 'arcade',
    point: 'play_multiplayer',
    area: ['联机区', 'Multiplayer area'],
    name: ['在联机区玩游戏', 'Playing an arcade game'],
  },
  watching_film: {
    scene: 'cinema',
    point: 'cinema_watch',
    area: ['一号厅', 'Screen One'],
    name: ['在放映厅看电影', 'Watching a movie'],
  },
  buying_movie_tickets: {
    scene: 'cinema',
    point: 'cinema_ticket',
    area: ['售票区', 'Ticket desk'],
    name: ['在影院买票', 'Buying a movie ticket'],
  },
  clinic_waiting: {
    scene: 'clinic',
    point: 'wait_seat',
    area: ['候诊区', 'Waiting area'],
    name: ['在诊所候诊', 'Waiting at the clinic'],
  },
  browsing_collectibles: {
    scene: 'collectibles_shop',
    point: 'poster_gallery',
    area: ['海报墙', 'Poster wall'],
    name: ['在谷子店看插画海报', 'Looking at illustrated posters'],
  },
  attending_community_event: {
    scene: 'community_hall',
    point: 'audience_left',
    area: ['观众席', 'Audience seating'],
    name: ['在社区活动馆看演出', 'Watching a community performance'],
  },
  reading_at_library: {
    scene: 'community_reading_house',
    point: 'communal_reading',
    area: ['共读区', 'Reading area'],
    name: ['在社区书屋读书', 'Reading at the community library'],
  },
  shopping_convenience: {
    scene: 'convenience_store',
    point: 'browse_ice_cream',
    area: ['冰柜旁', 'Freezer aisle'],
    name: ['在便利店挑冰淇淋', 'Choosing ice cream'],
  },
  trying_electronics: {
    scene: 'electronics_store',
    point: 'demo_counter',
    area: ['体验台', 'Demo counter'],
    name: ['在数码店体验样机', 'Trying a demo device'],
  },
  browsing_flowers: {
    scene: 'flower_shop',
    point: 'browse_flowers',
    area: ['鲜花区', 'Flower display'],
    name: ['在花店选花', 'Choosing flowers'],
  },
  gym_running: {
    scene: 'gym',
    point: 'gym_treadmill',
    area: ['有氧区', 'Cardio area'],
    name: ['在健身房跑步', 'Running on a treadmill'],
  },
  visiting_adoption_yard: {
    scene: 'pet_store',
    point: 'meet_dog',
    area: ['领养小院', 'Adoption yard'],
    name: ['在领养小院看小狗', 'Visiting a dog in the adoption yard'],
  },
  eating_at_restaurant: {
    scene: 'restaurant',
    point: 'restaurant_middle_table',
    area: ['中厅', 'Dining room'],
    name: ['在小镇餐馆吃饭', 'Eating at the town restaurant'],
  },
  visiting_riverside_plaza: {
    scene: 'riverside_plaza',
    point: 'fountain',
    area: ['喷泉广场', 'Fountain plaza'],
    name: ['在滨河广场看喷泉', 'Watching the fountain'],
  },
  resting_in_shade: {
    scene: 'shade_walk',
    point: 'trail_bench',
    area: ['树下长椅', 'Bench under the trees'],
    name: ['在树荫步道休息', 'Resting on the shaded walk'],
  },
} as const satisfies Record<
  string,
  { scene: keyof typeof scenes; point: string; area: LocalizedLabels; name: LocalizedLabels }
>;

function isActivityStop(value: unknown): value is keyof typeof activityStops {
  return typeof value === 'string' && Object.hasOwn(activityStops, value);
}

function isSceneId(value: unknown): value is keyof typeof scenes {
  return typeof value === 'string' && Object.hasOwn(scenes, value);
}

const townIdentifier = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const snapshot = z.strictObject({
  scene: z.custom<keyof typeof scenes>(isSceneId),
  point: townIdentifier,
  activity: townIdentifier.transform((id) =>
    id === 'idle' || id === 'walking' || id === 'crossing' || isActivityStop(id) ? id : null,
  ),
  destination: townIdentifier.transform((id) => (isSceneId(id) ? id : undefined)).optional(),
  updatedAt: z.int().nonnegative(),
  residentGeneration: z.int().positive().optional(),
  paused: z.boolean().optional(),
});
const clockSnapshot = z.strictObject({
  mode: z.enum(['real', 'virtual']),
  at: z.int().nonnegative().max(8.64e15),
});
const recentEventsSchema = z.array(z.string());

export type TownPromptState = z.infer<typeof snapshot>;
export type TownPromptClock = z.infer<typeof clockSnapshot>;
export interface TownPromptContext {
  state: TownPromptState | null;
  clock?: TownPromptClock;
  recentEvents?: readonly string[];
}

const maxMovingAgeMs = 15_000;
const clockFormats = {
  zh: new Intl.DateTimeFormat('zh', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  en: new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
};

export function parseTownRecentEvents(raw: unknown): string[] | undefined {
  try {
    const parsed = recentEventsSchema.safeParse(raw);
    if (!parsed.success) return undefined;
    const items = parsed.data
      .map((entry) => entry.replace(/\s+/g, ' ').trim())
      .filter((entry) => entry.length > 0)
      .slice(0, MAX_TOWN_EVENT_RECENT_COUNT)
      .map((entry) => [...entry].slice(0, MAX_TOWN_EVENT_RECENT_LENGTH).join('').trim());
    return items.length > 0 ? items : undefined;
  } catch {
    return undefined;
  }
}

export function parseTownPromptState(raw: unknown): TownPromptState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { recentEvents: _recentEvents, ...snapshotFields } = raw as Record<string, unknown>;
  const parsed = snapshot.safeParse(snapshotFields);
  if (!parsed.success) return null;
  const state = parsed.data;
  if (state.activity === 'crossing' && !crossingScenes.has(state.scene)) return null;
  const stop = isActivityStop(state.activity) ? activityStops[state.activity] : null;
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
}

export async function readTownPromptState(
  read: () => Promise<unknown>,
): Promise<TownPromptState | null> {
  try {
    return parseTownPromptState(await abortable(read(), AbortSignal.timeout(300)));
  } catch {
    return null;
  }
}

export async function readTownPromptClock(
  read: () => Promise<unknown>,
  signal: AbortSignal,
): Promise<TownPromptClock | null> {
  if (signal.aborted) return null;
  try {
    const parsed = clockSnapshot.safeParse(await abortable(read(), signal));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function townSystemInstruction(language: ToolPromptLanguage): string {
  return language === 'zh-CN'
    ? '你在 LimeA 小镇有自己的日常。用户问你现在在哪、在做什么或小镇现在几点时，以本轮提供的「当前小镇状态」为准，用你自己的语气自然回答。若本轮有小镇工具，可以查询住客状态，也可以在决定出发时安排自己的行程。请按工具回执区分已安排、在路上和已到达。状态暂时未同步时，可以如实说明。'
    : 'You have a daily life in LimeA Town. When asked where you are, what you are doing, or what time it is in town, answer naturally in your own voice using this turn’s current town state. When town tools are available, you can check residents or arrange your own activity once you decide to go. Follow the tool result to distinguish an arranged trip, travel in progress, and arrival. If your state is unavailable, say so.';
}

function townStateLines(state: TownPromptState, zh: boolean): string[] {
  const place = scenes[state.scene][zh ? 0 : 1];
  if (state.activity === null) return [zh ? `地点：${place}` : `Location: ${place}`];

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
  };
  const action = isActivityStop(state.activity)
    ? activityStops[state.activity].name[zh ? 0 : 1]
    : actions[state.activity];
  return zh
    ? [
        `地点：${place}${area ? ' · ' + area : ''}`,
        `动作：${action}`,
        `阶段：${state.paused ? '已暂停' : walking ? '在路上' : '已到达'}`,
        ...(walking && destination && destination !== place ? [`目的地：${destination}`] : []),
      ]
    : [
        `Location: ${place}${area ? ' · ' + area : ''}`,
        `Activity: ${action}`,
        `Phase: ${state.paused ? 'Paused' : walking ? 'On the way' : 'Arrived'}`,
        ...(walking && destination && destination !== place ? [`Destination: ${destination}`] : []),
      ];
}

function townClockLine(clock: TownPromptClock, zh: boolean): string {
  const displayedTime = Math.floor(clock.at / 60_000) * 60_000;
  const value = clockFormats[zh ? 'zh' : 'en'].format(displayedTime);
  return zh
    ? `小镇时间：${value}（${clock.mode === 'virtual' ? '虚拟时间' : '现实时间'}）`
    : `Town time: ${value} (${clock.mode === 'virtual' ? 'virtual time' : 'real time'})`;
}

export function townStateMessage(
  { state, clock, recentEvents }: TownPromptContext,
  language: ToolPromptLanguage,
): ModelMessage {
  const zh = language === 'zh-CN';
  const lines = [zh ? '【当前小镇状态】' : '[Current Town State]'];
  if (state) lines.push(...townStateLines(state, zh));
  if (clock) lines.push(townClockLine(clock, zh));
  if (recentEvents?.length) {
    lines.push(
      zh ? '近期小镇见闻：' : 'Recent town events:',
      ...recentEvents.map((item) => `- ${item}`),
    );
  }
  return { role: 'user', content: lines.join('\n') };
}
