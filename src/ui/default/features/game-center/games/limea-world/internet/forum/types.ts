import type { Motif } from '../art';

export type Board = Motif | 'ai' | 'anime' | 'games';
export type Reply = [author: string, body: string];
export type Floor = [author: string, body: string, likes: number, replies?: Reply[]];

// 作者名「楼主」在同一主题内始终指向发帖账号。楼层号取原始顺序，不随筛选重排。
export type Seed = {
  id: number;
  board: Board;
  author: string;
  minutes: number;
  views: number;
  likes: number;
  title: string;
  topic: string;
  body: string;
  images?: string[];
  video?: number;
  floors: Floor[];
};
