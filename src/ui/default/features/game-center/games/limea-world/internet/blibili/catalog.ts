import type { Entry } from '../feed';
import { picture, catalog } from '../../pack';

const desk = picture('internet/blibili/covers/desk.webp');
const livePhoto = picture('internet/blibili/covers/live-photo.webp');
const liveStudio = picture('internet/blibili/covers/live-studio.webp');
const liveStreet = picture('internet/blibili/covers/live-street.webp');
const liveAudio = picture('internet/blibili/covers/live-audio.webp');

export const categories = {
  ai: 'bvAI',
  fandom: 'bvFandom',
  drama: 'bvDrama',
  tutorial: 'bvTutorial',
  digital: 'bvDigital',
  satire: 'bvSatire',
  games: 'bvGames',
  music: 'bvMusic',
  food: 'bvFood',
  animals: 'bvAnimals',
  knowledge: 'bvKnowledge',
  life: 'bvLife',
  travel: 'bvTravel',
} as const;

export type VideoInfo = {
  image: string;
  // 作者在头像图集中的位置，从左上角起按行编号。
  avatar: number;
  category: keyof typeof categories;
  series?: string;
  duration: string;
  views: number;
  danmaku: number;
  lines: string[];
};

// 站内样例的热度和弹幕只供展示，不写入本局的公开动态。
export type VideoEntry = Entry & { video: VideoInfo };
export const videoEntries = catalog<VideoEntry[]>('blibili');
const liveCovers = {
  photo: livePhoto,
  studio: liveStudio,
  street: liveStreet,
  audio: liveAudio,
  chip: desk,
  paper: liveStudio,
};
export function videoImage(item: Entry) {
  return item.post?.image ?? item.video?.image ?? liveCovers[item.cover];
}
