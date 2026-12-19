import type { Motif } from './art';
import type { PublicWorld, Site } from './browser';
import { sites } from './browser';
import type { useWords } from '../panels';

export type Entry = {
  id: string;
  site: Site;
  title: string;
  body: string;
  author: string;
  day?: number;
  cover: Motif;
  mine?: boolean;
};
// Opening editorial content is separate from live posts and never participates in sales or model context.
const guides: [Site, Motif, string, string][] = [
  [
    'video',
    'studio',
    '预算有限，怎么把桌面改成小型摄影棚？',
    '靠窗放一张白桌，拿快递盒垫高手机。对着同一件物品拍两遍，比较正午和傍晚的窗光。',
  ],
  [
    'video',
    'audio',
    '深夜电台 · 雨落在屋檐下',
    '放学后的走廊、窗台上的花盆、雨打在旧铁棚上。把三种生活里的声音剪成一段夜晚。',
  ],
  [
    'video',
    'photo',
    '拍照时有人闭眼，我试了三种补救方式',
    '拍合影时打开连拍，先找出构图最好的一张，再对齐其他帧。导出前要检查光线和发丝。',
  ],
  [
    'video',
    'paper',
    '从一张小票开始的月度复盘',
    '记下开支、销售额和退货，把一次投入和每月支出分开。看清利润来自哪里。',
  ],
  [
    'video',
    'chip',
    '本地跑模型，显存都花在哪儿？',
    '模型权重和对话上下文都要占用显存。用同一份素材比较不同长度的对话，观察速度和占用。',
  ],
  [
    'forum',
    'studio',
    '小团队用什么工具整理会议记录？',
    '试过共享文档，也试过每个人写一份总结。想找一个能把会议结论按负责人自动拆开的工具，最好不用切换窗口。',
  ],
  [
    'forum',
    'street',
    '征集城市散步路线，想看看大家的周末',
    '沿途有能坐下来休息的小店吗？带一张街角的照片，聊聊最喜欢的一段路。',
  ],
  [
    'question',
    'paper',
    '第一款产品应该怎么定价？',
    '先算出在不同定价下分别要售出多少份才回本。再看看用户有什么免费替代品，谁愿意为省下的时间付费。',
  ],
  [
    'question',
    'photo',
    '怎样判断一个热点适不适合自己的账号？',
    '把新话题放在以前的评论旁边，看粉丝有没有主动问过。先做一期低成本内容，对比新增关注和后续成交。',
  ],
  [
    'shorts',
    'street',
    '十五秒，沿着海边走过一座城',
    '镜头跟着光影从街口走到防波堤。用街道、路人和海浪各做一个转场。',
  ],
  [
    'shorts',
    'audio',
    '声音挑战 · 猜猜这是哪里',
    '关掉画面，只保留三段环境声。你能听出这是清晨的哪条街吗？',
  ],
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
  id: 'guide-' + i,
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
  return [...live.reverse(), ...editorial];
}
export function includesQuery(item: Entry, query: string) {
  return [item.author, item.body, item.title, sites[item.site].name].some((field) =>
    field.toLowerCase().includes(query.trim().toLowerCase()),
  );
}
