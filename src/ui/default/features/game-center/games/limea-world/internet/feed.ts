import { publicPost } from '../../../../../../../shared/games/limea-world/live-post';
import { describe } from '../../../../../../../shared/games/limea-world/web-directory';
export { describe };
import type { Motif } from './art';
import type { PublicWorld, Site } from './browser';
import type { WorldSite } from '../pack';
import { postImage } from './post-image';
import type { useWords } from '../panels';
import { type VideoInfo, videoEntries } from './blibili/catalog';
import { forumEntries } from './forum/catalog';
import type { Seed } from './forum/types';
import { type ShortInfo, shortEntries } from './douying/catalog';
import { type NoteInfo, noteEntries } from './notes/catalog';
import { type QuestionInfo, questionEntries } from './zhihu/catalog';

export type Entry = {
  id: string;
  site: Site;
  title: string;
  body: string;
  author: string;
  day?: number;
  cover: Motif;
  mine?: boolean;
  /** 团队投稿与旧版市场动态共用 live 编号。纯文字投稿不补占位图。 */
  post?: { image: string | undefined };
  video?: VideoInfo;
  thread?: Seed;
  short?: ShortInfo;
  note?: NoteInfo;
  question?: QuestionInfo;
  web?: Omit<WorldSite, 'load' | 'media'>;
};
function motif(text: string): Motif {
  if (/照片|拍|合影|毕业/.test(text)) return 'photo';
  if (/城市|散步|漫步|生活/.test(text)) return 'street';
  if (/音|电台|剪辑/.test(text)) return 'audio';
  if (/模型|显卡|芯片/.test(text)) return 'chip';
  return /桌|办公|工具|软件/.test(text) ? 'studio' : 'paper';
}
export function feed(w: PublicWorld, t: ReturnType<typeof useWords>): Entry[] {
  const live: Entry[] = w.posts.map((post, i) => {
    const value = publicPost(w, post, i, t);
    return {
      ...value,
      cover: motif(post.title ? post.title + post.text : value.body),
      ...(post.title ? { post: { image: postImage(post, w.pictures) } } : {}),
    };
  });
  return [
    ...live.reverse(),
    ...videoEntries,
    ...forumEntries,
    ...shortEntries,
    ...noteEntries,
    ...questionEntries,
  ];
}
