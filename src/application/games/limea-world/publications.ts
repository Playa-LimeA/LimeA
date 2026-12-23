import { respondName } from '../../../shared/games/limea-world/chat-reply.ts';
import {
  chatPostSchema,
  listAssetsSchema,
  listAssetsName,
  publishPostName,
  postChannels,
  publicPostSchema,
  needsImage,
  type ChatPost,
  type ListAssets,
  type PostChannel,
} from '../../../shared/games/limea-world/chat-post.ts';
import {
  postAssets,
  postAssetIds,
  type PostAssetId,
} from '../../../shared/games/limea-world/post-assets.ts';
import { postSvgGuide, sanitizePostSvg } from '../../../shared/games/limea-world/post-svg.ts';
import type { Role, World } from '../../../shared/games/limea-world/world.ts';
import type { Turn } from './rules.ts';

const sites: Record<PostChannel, RegExp> = {
  video: /blibili|bilibili|哔哩哔哩|b\s*站|视频站/i,
  forum: /(?:百[度渡])?(?:贴吧|论坛)|tieba/i,
  shorts: /抖映|抖音|douyin/i,
  notes: /小红[书薯]|xiaohongshu|xhs/i,
  question: /知[乎呼]|zhihu/i,
};
type Request = { seat: Role; body: string } & (
  | { kind: 'assets' }
  | { kind: 'clarify'; reason: string }
  | { kind: 'publish'; channel: PostChannel; attachmentId?: string }
);
type Publication = Extract<Request, { kind: 'publish' }>;

// 素材卡只向草稿填入一种可编辑的指令，不占用另一份会话状态。
const imagePrefix = /^(?:用\s*([a-z]+)\s*配图|use image ([a-z]+))\s*[,，]\s*/i;
const imageSuffix =
  /[,，]\s*(?:配图\s*([a-z]+)|image ([a-z]+)|配\s*svg\s*海报|不配图|纯文字|只发文字|无需配图|不要配图)\s*[。.!！]?$/i;
function imageChoice(body: string) {
  const tag = imageSuffix.exec(body) ?? imagePrefix.exec(body);
  if (/纯文字|只发文字|不配图|无需配图|不要配图/.test(body)) return 'text';
  if (/配\s*svg\s*海报|用\s*svg\s*(?:画|绘|配|做|制作)/i.test(body)) return 'svg';
  return (tag?.[1] ?? tag?.[2])?.toLowerCase();
}

// 只认玩家本轮的指令。引文及冒号后的素材可作正文，不能指定发布动作或变更站点。
export function postRequest(t: Turn): Request | undefined {
  const cmd = t.command;
  if (cmd.kind !== 'ask') return;
  const body = cmd.text.replace(/^[ \t]*>.*$/gm, '').trim();
  const instruction = body
    .replace(imagePrefix, '')
    .replace(/“[^”]*”|「[^」]*」|《[^》]*》|"[^"]*"/g, '')
    .split(/[:：\n]/, 1)[0]!
    .trim();
  const seat =
    cmd.role === 'meeting'
      ? t.actors.includes('growth')
        ? 'growth'
        : (t.actors[0] ?? 'growth')
      : cmd.role;
  if (/提案|企划|公司资产|总资产|净资产|固定资产/.test(instruction)) return;
  const lookup =
    /(?:列出|有哪|查看|查找|看看|看下|搜一下|能用|有哪些|给我|找|挑|选|列一下|查一下|提供).*(?:素材|资产|配图|图片|封面|提示词)|(?:素材|资产|配图|图片|封面|提示词).*(?:有哪些|有什么|列表)|(?:list|find|show).*(?:assets|prompts|images)/i.test(
      instruction,
    );
  const candidates = postChannels.filter((site) => sites[site].test(instruction));
  const request = candidates
    .reduce((s, key) => s.replace(sites[key], '站点'), instruction)
    .replace(/\s/g, '')
    .replace(/用站点/, '在站点')
    .replace(/站点[上里]/, '站点');
  const action =
    /^(?:请|麻烦|帮我|帮忙|给我|你|再|直接|现在|去|在|往|到|向|内容运营|助理|站点|，|,)*(?:发布(?!会|时间|渠道)|发[个一条篇张帖贴到在下]|投稿|发文|发视频|发笔记|发动态|提问|发$|上传(?:一[个条])?视频)/.test(
      request,
    ) ||
    /^(?:请|麻烦|帮我|你|给我|直接)*(?:用|把|将|先查|先选|先找|先列出).{1,100}(?:发到站点|发布到站点|站点发[帖贴布一个条篇]|站点投稿|站点提问)/.test(
      request,
    ) ||
    /^(?:please\s+)?(?:post|publish)\b/i.test(instruction);
  const uncertain =
    /别发|别再|不发|不要(?!配图)|不用|不想|不许|不必|禁止|先别|暂不|先不|取消|别在|别去|能否|要不要|怎么|如何|建议|如果|假如|是否|会不会|觉得|讨论|草稿|只写|试写|润色|改一下|文案给我|(?:发[帖贴布]?|投稿|提问)(?:之?前|过|了|的)|说过|他说|她说|有人说|[？?]|[吗呢][。！!]*$|先给我看|确认后|\b(?:don't|not|never|should|how|if|draft)\b/i;
  if (
    !action ||
    uncertain.test(instruction) ||
    /(?:别|先不|暂不|不要|不许|禁止|取消)(?:再|急着|直接)?(?:发|投)|只要草稿|不发布|先给我看/.test(
      body,
    )
  )
    return lookup ? { seat, body, kind: 'assets' } : undefined;
  if (
    !candidates.length &&
    !/发[帖贴]|发(?:一)?[条篇个]?(?:视频|笔记|动态|帖子)|投稿/.test(instruction)
  )
    return;
  if (candidates.length !== 1)
    return {
      seat,
      body,
      kind: 'clarify',
      reason: '请指定一个要发布的平台，例如“在小红薯发布笔记：夏日桌搭”。',
    };
  const channel = candidates[0]!;
  const choice = imageChoice(body);
  if (cmd.attachmentId && choice)
    return {
      seat,
      body,
      kind: 'clarify',
      reason: '已选择资产库图片，请移除文字里的配图或纯文字要求，或先取消选图再发布。',
    };
  if (needsImage(channel) && choice === 'text')
    return {
      seat,
      body,
      kind: 'clarify',
      reason: '这个平台需要配图。可以先说“列出可用配图”，或到百渡贴吧、知呼发纯文字。',
    };
  return {
    seat,
    body,
    kind: 'publish',
    channel,
    ...(cmd.attachmentId && { attachmentId: cmd.attachmentId }),
  };
}

function matches(query: string) {
  const key = query.replace(/\s/g, '').toLowerCase();
  return postAssetIds.filter(
    (id) =>
      !key ||
      [
        id,
        ...postAssets[id],
        ...(['deepseek', 'claude', 'gpt', 'gemini', 'qwen'].includes(id) ? ['ai娘'] : []),
      ].some((word) => word.replace(/\s/g, '').toLowerCase().includes(key)),
  );
}

export function listPostAssets(input: ListAssets) {
  const { kind = 'all', query = '' } = listAssetsSchema.parse(input);
  const ids = matches(query);
  const feedback = JSON.stringify(
    ids.map((assetId) => {
      const [name, prompt] = postAssets[assetId];
      return { assetId, name, ...(kind === 'image' ? {} : { prompt }) };
    }),
  );
  return { assets: { ids, prompts: kind !== 'image' }, feedback };
}

export function postGuide(request: Request, seat: Role, allowLookup: boolean, multiple = false) {
  if (request.kind === 'clarify') return request.reason + ' 本轮未发布。';
  if (request.seat !== seat) return '本轮由其他成员负责，讨论选题即可，不能声称已发布。';
  const lookup = allowLookup
    ? '按需调用 ' +
      listAssetsName +
      (multiple ? '，可换词再查，展示最后一次结果。' : ' 一次，') +
      'query 填单个关键词或留空，kind 选 image 素材、prompt 提示词或 all。返回的 assetId 可直接用，无需读取文件。'
    : '本轮不查图库。';
  if (request.kind === 'assets')
    return (
      lookup +
      ' 只向老板介绍素材，不发布。请按需查询，AI 娘合集可查 ai娘。结果会自动展示配图，想看提示词时用 prompt，答复不用复述提示词。' +
      (!allowLookup ? listPostAssets({ kind: 'all' }).feedback : '')
    );
  const instructions = [
    `仅按老板本轮明确指令，用公司账号在游戏虚拟站点发布一条内容。只是在讨论、要求草稿或指令不清时用 ${respondName} 追问，不发布。`,
    '调用 ' +
      publishPostName +
      ' 一次即交稿。post.channel 必须为 ' +
      request.channel +
      '，title 为 64 字内标题，text 为 1200 字内的公开正文。note 单独回复老板，整轮完成后才发布。禁止公开私信、财务和内部企划。',
  ];
  if (request.attachmentId)
    return [
      ...instructions,
      '老板已在本机选图，必须填 post.assetId="attached"，不要填写 post.svg。你看不到图片，请按老板的文字写稿，不猜测画面、不在正文写配图标记。',
    ].join('\n');
  return [
    ...instructions,
    needsImage(request.channel)
      ? '必须配图，视频使用静态封面。'
      : '可以只发文字，纯文字时省略配图字段。',
    '本轮没有附件，禁止使用 attached。配图二选一：post.assetId 选本地图片编号，或直接编写 post.svg。无外链和额外生图。按指定的配图编号、SVG 或纯文字要求交稿，配图指令不写入标题或正文。常用素材 deepseek 鲸鱼、claude 编程、gpt 星图、gemini 猫耳、qwen 千问、desk 桌面。',
    lookup,
    postSvgGuide,
  ].join('\n');
}

function validatePicture(request: Publication, post: ChatPost['post']) {
  const choice = imageChoice(request.body);
  const selected = post.assetId ?? (post.svg ? 'svg' : 'text');
  if ((selected === 'attached') !== !!request.attachmentId || (choice && choice !== selected))
    throw new Error('game-post-image');
}

export function publicationReply(t: Turn, seat: Role, input: ChatPost) {
  const request = postRequest(t);
  const { note, post } = chatPostSchema.parse(input);
  if (request?.kind !== 'publish' || request.seat !== seat || post.channel !== request.channel)
    throw new Error('game-post-unavailable');
  validatePicture(request, post);
  // 兼容游戏的普通答复结构，真实站点只取经过校验的 post.channel。
  const reply = {
    title: '团队投稿',
    note,
    score: 50,
    pick: 0,
    cost: 3000,
    price: 29,
    channel: 'forum' as const,
  };
  return { reply, post };
}

function localAsset(body: string): PostAssetId {
  if (/千问/.test(body)) return 'qwen';
  return (
    postAssetIds.find((id) => body.toLowerCase().includes(id)) ??
    postAssetIds.find((id) => postAssets[id][0].split(' · ').some((name) => body.includes(name))) ??
    (/鲸/.test(body)
      ? 'deepseek'
      : /海|旅行/.test(body)
        ? 'train'
        : /拍摄|摄影/.test(body)
          ? 'camera'
          : 'desk')
  );
}

function localSelection(body: string) {
  const query = body.replace(
    /请|麻烦|帮我|给我|列出|列一下|挑选|看看|看下|查看|找找|有哪[些种]|有什么|查一下|搜索|查找|查询|可用|通用|全部|所有|预设|图片|配图|提示词|封面|素材|资产|列表|的|\b(?:please|list|show|find|all|assets?|images?|prompts?|for)\b|[？?。，,！!：:\s]/gi,
    '',
  );
  return { ids: matches(query), prompts: /提示词|prompts?/i.test(body) };
}

function localPost({ body, channel, attachmentId }: Publication): ChatPost['post'] | undefined {
  // 本地模式只刊登玩家给出的正文，避免把聊天指令直接当成帖子。
  const text = body
    .match(/[:：\n]([\s\S]+)$/)?.[1]
    ?.replace(imageSuffix, '')
    .trim();
  const choice = imageChoice(body);
  if (!text || (needsImage(channel) && choice === 'text')) return;
  const title = Array.from(text.split('\n')[0]!).slice(0, 32).join('');
  if (attachmentId) return { channel, title, text, assetId: 'attached' };
  if (choice === 'text') return { channel, title, text };
  if (choice === 'svg') {
    const caption = Array.from(title)
      .slice(0, 14)
      .join('')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
    const svg =
      '<svg viewBox="0 0 960 540"><rect width="960" height="540" fill="#182c59"/><circle cx="845" cy="54" r="240" fill="#ffad68"/><circle cx="130" cy="528" r="158" fill="#65dbcb"/><text x="72" y="295" font-size="55" font-weight="bold" fill="#fff">' +
      caption +
      '</text></svg>';
    return { channel, title, text, svg };
  }
  if (choice) {
    const assetId = postAssetIds.find((id) => id === choice);
    return assetId ? { channel, title, text, assetId } : undefined;
  }
  return needsImage(channel) || /配图|附图|带图/.test(body)
    ? { channel, title, text, assetId: localAsset(body) }
    : { channel, title, text };
}

export function finishPublication(s: World, t: Turn, lines: World['messages']) {
  const request = postRequest(t);
  if (!request) return false;
  const { seat, body } = request;
  const line = lines.find((m) => m.role === seat)!;
  const answer = t.answers[seat];
  if (request.kind === 'clarify') line.text = request.reason;
  else if (request.kind === 'assets') {
    const assets = answer ? answer.assets : localSelection(body);
    if (assets?.ids.length) line.assets = assets;
    if (!answer)
      line.text = line.assets
        ? '找到了 ' + line.assets.ids.length + ' 张配图。'
        : '没有找到匹配的配图，试试“列出全部素材”。';
  } else {
    const draft = t.actors.length ? answer?.post : localPost(request);
    if (!draft) {
      line.text = t.actors.length
        ? '本轮没有发布成功，请重新确认平台和内容。'
        : '请在冒号后写出要发布的正文。视频、短片和笔记需要配图。';
    } else {
      const checked = publicPostSchema.parse(draft);
      validatePicture(request, checked);
      const { assetId, svg, ...post } = checked;
      if (post.channel !== request.channel) throw new Error('game-post-channel');
      const published: World['posts'][number] = { ...post, day: s.day, author: seat };
      if (assetId === 'attached') published.libraryId = request.attachmentId!;
      else if (assetId) published.assetId = assetId;
      else if (svg) published.svg = sanitizePostSvg(svg)!;
      line.postIndex = s.posts.length;
      s.posts.push(published);
      if (!answer) line.text = '已用公司账号发布，可以点开查看原帖。';
    }
  }
  return true;
}
