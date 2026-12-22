import type { Entry } from '../feed';
import { catalog } from '../../pack';

export const categories = {
  fashion: 'xhsFashion',
  food: 'bvFood',
  home: 'xhsHome',
  travel: 'bvTravel',
  pets: 'xhsPets',
  craft: 'xhsCraft',
  work: 'xhsWork',
  digital: 'bvDigital',
} as const;

export type NoteInfo = {
  avatar: number;
  category: keyof typeof categories;
  image?: string;
  second?: string;
  quote?: string;
  ratio: string;
  tags: string[];
  likes: number;
  minutes: number;
  comments: [string, string][];
};

export const noteEntries = catalog<Entry[]>('notes');
