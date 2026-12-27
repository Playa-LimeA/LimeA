import type { ComponentType } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  Building2,
  Dices,
  Cpu,
  Layers,
  MoonStar,
  Palette,
  Search,
  VenetianMask,
  type LucideIcon,
} from 'lucide-react';
import limeaWorldIcon from '../../assets/game-center/limea-world/icon.jpg';
import drawGuessIcon from '../../assets/game-center/draw-guess/icon.jpg';
import undercoverIcon from '../../assets/game-center/undercover/icon.jpg';
import bluffTavernIcon from '../../assets/game-center/bluff-tavern/icon.jpg';
import computeJourneyIcon from '../../assets/game-center/compute-journey/icon.jpg';
import mysteryScriptIcon from '../../assets/game-center/mystery-script/icon.jpg';
import aiWarsIcon from '../../assets/game-center/ai-wars/icon.jpg';
import werewolfIcon from '../../assets/game-center/werewolf/icon.svg?url';

export type GameId =
  | 'draw-guess'
  | 'undercover'
  | 'werewolf'
  | 'bluff-tavern'
  | 'estate-tycoon'
  | 'mystery-script'
  | 'limea-world'
  | 'ai-wars';

export interface GamePageProps {
  onExit: () => void;
  services: DesktopApi;
  /** 从主屏“继续游戏”进入时，直接接着这局玩。 */
  resumeMatchId?: string;
}

export interface GameEntry {
  id: GameId;
  /** `shell` 命名空间下的翻译键。 */
  nameKey: `gameCenter.games.${GameId}.name`;
  descriptionKey: `gameCenter.games.${GameId}.description`;
  /** 512×512 方形图，圆角由界面裁切；提供后替换下面的图形占位。 */
  icon?: string;
  /** 1600×900 封面；提供后替换开屏页的色块。 */
  cover?: string;
  /** 占位图标上的线条图形。 */
  glyph: LucideIcon;
  /** 占位图标与开屏页的两段底色，从亮到暗。 */
  tint: readonly [string, string];
  status: 'available' | 'coming-soon';
  /** 游戏画面是浅色底时设为 dark，状态栏改用深色字。默认浅色字。 */
  statusInk?: 'dark';
  /** 隐藏状态栏的主屏幕按钮，保留底部指示条。 */
  hideStatusBack?: boolean;
  /** 游戏做好后提供，按需加载游戏代码与资源。 */
  load?: () => Promise<{ default: ComponentType<GamePageProps> }>;
}

function entry(id: GameId, glyph: LucideIcon, tint: readonly [string, string]): GameEntry {
  return {
    id,
    nameKey: `gameCenter.games.${id}.name`,
    descriptionKey: `gameCenter.games.${id}.description`,
    glyph,
    tint,
    status: 'coming-soon',
  };
}

export const GAMES: readonly GameEntry[] = [
  {
    ...entry('limea-world', Building2, ['#b9acff', '#5d56d7']),
    icon: limeaWorldIcon,
    statusInk: 'dark',
    hideStatusBack: true,
    status: 'available',
    load: () => import('./games/limea-world/pack-entry'),
  },
  {
    ...entry('draw-guess', Palette, ['#3d5bff', '#1a238f']),
    icon: drawGuessIcon,
    statusInk: 'dark',
    status: 'available',
    load: () => import('./games/draw-guess'),
  },
  {
    ...entry('undercover', VenetianMask, ['#3c8a63', '#173a29']),
    icon: undercoverIcon,
    statusInk: 'dark',
    status: 'available',
    load: () => import('./games/undercover'),
  },
  // 谎言监狱：立项时叫“吹牛酒馆”，游戏 ID 和目录沿用旧名 bluff-tavern，
  // 玩家看到的名字在 i18n 的 games.bluff-tavern 里。见 docs/games/bluff-tavern-design.md 开头的名称说明。
  {
    ...entry('bluff-tavern', Dices, ['#e0894d', '#8a3418']),
    icon: bluffTavernIcon,
    status: 'available',
    load: () => import('./games/bluff-tavern'),
  },
  {
    ...entry('estate-tycoon', Cpu, ['#39b7a2', '#00685f']),
    icon: computeJourneyIcon,
    status: 'available',
    statusInk: 'dark',
    load: () => import('./games/compute-journey'),
  },
  {
    ...entry('mystery-script', Search, ['#8a7ee8', '#30287a']),
    icon: mysteryScriptIcon,
    statusInk: 'dark',
    status: 'available',
    load: () => import('./games/mystery-script'),
  },
  {
    ...entry('ai-wars', Layers, ['#6d54c9', '#241747']),
    icon: aiWarsIcon,
    status: 'available',
    statusInk: 'dark',
    load: () => import('./games/ai-wars'),
  },
  {
    ...entry('werewolf', MoonStar, ['#47507e', '#10192f']),
    icon: werewolfIcon,
    status: 'available',
    load: () => import('./games/werewolf'),
  },
];

export function findGame(id: GameId): GameEntry | undefined {
  return GAMES.find((game) => game.id === id);
}

const RECENT_KEY = 'limea.gameCenter.recent';
const RECENT_LIMIT = 3;

/** 最近打开过的游戏，供程序坞右侧展示；只记录本机打开顺序。 */
export function readRecentGames(): GameId[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is GameId => GAMES.some((game) => game.id === id));
  } catch {
    return [];
  }
}

export function rememberRecentGame(id: GameId): GameId[] {
  const next = [id, ...readRecentGames().filter((item) => item !== id)].slice(0, RECENT_LIMIT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // 存储不可用时本次仍按内存顺序显示。
  }
  return next;
}
