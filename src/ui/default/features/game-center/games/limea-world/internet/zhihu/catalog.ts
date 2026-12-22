import type { Entry } from '../feed';
import { catalog } from '../../pack';

export const topics = { ai: 'zhiAI', work: 'zhiWork', tech: 'zhiTech', life: 'zhiLife' } as const;
type Comment = [author: string, text: string];
export type Answer = {
  author: string;
  bio: string;
  votes: number;
  body: string;
  comments: Comment[];
  avatar: number;
};
export type QuestionInfo = {
  topic: keyof typeof topics;
  prompt: string;
  views: number;
  image?: string;
  answers: [Answer, Answer, ...Answer[]];
};

export const questionEntries = catalog<Entry[]>('zhihu');
