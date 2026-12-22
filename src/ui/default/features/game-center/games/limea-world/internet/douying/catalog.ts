import type { Entry } from '../feed';
import { catalog } from '../../pack';

export const topics = {
  games: 'dyGames',
  anime: 'dyAnime',
  music: 'dyMusic',
  food: 'dyFood',
  theater: 'dyTheater',
  life: 'dyLife',
  travel: 'dyTravel',
  pets: 'dyPets',
  tech: 'dyTech',
} as const;
export type ShortInfo = {
  topic: keyof typeof topics;
  image: string;
  minutes: number;
  duration: string;
  likes: number;
  tags: string[];
  comments: [name: string, text: string][];
};

export const shortEntries = catalog<Entry[]>('douying');
