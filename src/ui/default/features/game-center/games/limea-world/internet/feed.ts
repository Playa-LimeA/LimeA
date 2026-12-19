import type { Motif } from './art';
import type { PublicWorld, Site } from './browser';
import { sites } from './browser';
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
  video?: VideoInfo;
  thread?: Seed;
  short?: ShortInfo;
  note?: NoteInfo;
  question?: QuestionInfo;
};
// Opening editorial content is separate from live posts and never participates in sales or model context.
const guides: [Site, Motif, string, string][] = [
  [
    'open',
    'studio',
    '用对话整理用户反馈',
    '选取公开评论，按使用场景、遇到的问题和想要的改进分类。保留原话供人工核对。',
  ],
  [
    'open',
    'paper',
    '为产品撰写一页发布说明',
    '从用户最关心的一个问题开始，说明适用范围、价格和限制。发布前检查每个承诺是否能够兑现。',
  ],
  [
    'anthropic',
    'paper',
    '怎样让长文档里的信息更好找',
    '把引用按主题整理，记录每个结论在原文的位置，把尚未核实的判断单独列出。',
  ],
  [
    'anthropic',
    'photo',
    '阅读带图报告时如何交叉检查',
    '先核对图例、坐标轴和单位，再将图中趋势与正文数字逐项对照。',
  ],
  [
    'gpu',
    'chip',
    '开发者专栏 · 选择适合的显卡',
    '在同一份工作负载下比较处理速度、峰值显存和功耗。优先测试平时最常用的项目。',
  ],
  [
    'gpu',
    'studio',
    '小型工作室的渲染工作流',
    '先做低分辨率预览，确认镜头再输出高质量画面。相同的静态物体可以批量处理。',
  ],
];
const editorial: Entry[] = guides.map(([site, cover, title, body], i) => ({
  site,
  cover,
  title,
  body,
  // 品牌专栏沿用原有地址，guide-0 到 guide-10 由各站目录维护。
  id: 'guide-' + (11 + i),
  author: sites[site].name,
}));
function motif(text: string): Motif {
  if (/照片|拍|合影|毕业/.test(text)) return 'photo';
  if (/城市|散步|漫步|生活/.test(text)) return 'street';
  if (/音|电台|剪辑/.test(text)) return 'audio';
  if (/模型|显卡|芯片/.test(text)) return 'chip';
  return /桌|办公|工具|软件/.test(text) ? 'studio' : 'paper';
}
export function feed(w: PublicWorld, t: ReturnType<typeof useWords>): Entry[] {
  const live: Entry[] = w.posts.map(({ day, channel, text, author }, i) => {
    const mine = author === 'product' || author === 'studio' || author === 'growth';
    const rival =
      author === 'rivalA' || author === 'rivalB'
        ? w.rivals[author === 'rivalA' ? 0 : 1]?.name
        : undefined;
    const by = mine ? w.company : (rival ?? t(author));
    const clean = (text.startsWith(by + ' · ') ? text.slice(by.length + 3) : text).trim();
    const headline = clean.split(/[。？！\n]/, 1)[0]?.trim() || clean;
    const title = headline.length > 38 ? headline.slice(0, 37) + '…' : headline;
    return {
      id: 'live-' + i,
      site: channel,
      day,
      title,
      author: by,
      mine,
      body: clean,
      cover: motif(clean),
    };
  });
  return [
    ...live.reverse(),
    ...videoEntries,
    ...forumEntries,
    ...shortEntries,
    ...noteEntries,
    ...questionEntries,
    ...editorial,
  ];
}
export function includesQuery(item: Entry, query: string) {
  const compact = (text: string) => text.replace(/\s+/g, '').toLowerCase();
  const keyword = compact(query);
  if (!keyword) return true;
  const contains = (value?: string) => !!value && compact(value).includes(keyword);
  return (
    [
      item.author,
      item.body,
      item.title,
      sites[item.site].name,
      item.thread?.topic,
      item.video?.series,
      item.question?.prompt,
      item.note?.quote,
    ].some(contains) ||
    !!item.question?.answers.some(({ author, body }) => contains(author) || contains(body)) ||
    !!item.note?.tags.some(contains) ||
    !!item.short?.tags.some(contains)
  );
}
