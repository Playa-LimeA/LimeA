import { cast, portraitUrl, type Character } from './Cast';
import shipIcon from './assets/games/icons/ship.webp';
import warsIcon from './assets/games/icons/ai-wars.webp';
import drawIcon from './assets/games/icons/draw-guess.webp';
import wolfIcon from './assets/games/icons/werewolf.svg';
import bluffIcon from './assets/games/icons/bluff-tavern.webp';
import spyIcon from './assets/games/icons/undercover.webp';
import mysteryIcon from './assets/games/icons/mystery-script.webp';
import boardIcon from './assets/games/icons/compute-journey.webp';
import worldIcon from './assets/games/icons/limea-world.webp';
import sharkIcon from './assets/games/icons/shark.webp';
import gomokuIcon from './assets/games/icons/gomoku.webp';
import title from './assets/games/ship-title.webp';
import roles from './assets/games/ship-roles.webp';
import unity from './assets/games/unity.webp';
import wars from './assets/games/ai-wars.webp';
import drawing from './assets/games/draw.webp';
import wolf from './assets/games/wolf.webp';
import wolfStart from './assets/games/wolf-start.webp';
import bluff from './assets/games/bluff-tavern.webp';
import spy from './assets/games/undercover.webp';
import gomoku from './assets/games/gomoku.webp';
import play from './assets/home/play.webp';
import mystery from './assets/home/mystery.webp';
import board from './assets/home/board.webp';
import office from './assets/home/office.webp';
import shark from './assets/home/shark.webp';

function host(id: Character['id'], name: string) {
  return { id, name, portrait: portraitUrl(cast.find((c) => c.id === id)!) };
}

const whale = host('DeepSeek', '鲸鲸');
const doubao = host('Doubao', '豆包');
const glm = host('GLM', 'GLM');
const qwen = host('Qwen', '千问');
export const hosts = [whale, doubao, glm, qwen];

export interface GamePreview {
  label: string;
  src: string;
  alt: string;
  tag: string;
  text: string;
  illustration?: boolean;
}

interface Game {
  title: string;
  icon: string;
  host: typeof whale;
  invite: string;
  previews: [GamePreview, ...GamePreview[]];
}

export const games: Game[] = [
  {
    title: '我要上线！',
    icon: shipIcon,
    host: whale,
    invite: '我来打头阵，你帮我挑技能，好不好？',
    previews: [
      {
        label: '标题画面',
        src: title,
        alt: '星空下，两位像素角色站在湖面上',
        tag: '像素生存 · 开发中',
        text: '“谁拔了我的 GPU？！”带着 AI 娘冲进模型里，清掉广告虫。升级时三选一，看看这次能凑出什么技能。',
      },
      {
        label: '选择角色',
        src: roles,
        alt: '像素角色选择页与技能介绍',
        tag: '像素生存 · 开发中',
        text: '小克在远处召唤落剑，大肥鱼冲到跟前打三连拳。要不要试试和白龙并肩作战的 G 老师？',
      },
    ],
  },
  {
    title: '谁是模王！',
    icon: warsIcon,
    host: whale,
    invite: '你先出牌，我保证不偷看你的手牌！',
    previews: [
      {
        label: 'Unity 独立版',
        src: unity,
        alt: '晴风小镇的对战场地和手牌',
        tag: '独立游戏 · 卡牌对战',
        text: '在晴风小镇来场一对一。自己出牌，或看两位对手过招。连上 LimeA，单挑时还能和对手聊两句。',
      },
      {
        label: '游戏中心版',
        src: wars,
        alt: '手账版的对战、牌组和角色选择入口',
        tag: '游戏中心 · 预览体验',
        text: '翻开手账挑一位 AI 娘，组好牌再分配算力。想看技能演出，还可以另装演出包。',
      },
    ],
  },
  {
    title: '你画我猜',
    icon: drawIcon,
    host: doubao,
    invite: '说好了，这次不许把我的猫猜成土豆！',
    previews: [
      {
        label: '多人同桌',
        src: drawing,
        alt: '你画我猜的圆桌座位、词库和玩法选择',
        tag: '游戏中心 · 派对',
        text: '轮流当画家，看谁抢答最快。再来一轮接龙，看看你画的小猫传到最后，究竟变成了什么。',
      },
      {
        label: '两人轮流画',
        src: play,
        illustration: true,
        alt: '伙伴们围在沙发旁一起猜画',
        tag: '聊天插件 · 双人',
        text: '只跟正在聊天的角色玩。轮流画、轮流猜，不计分。记得给她选个能看图的模型。',
      },
    ],
  },
  {
    title: '狼人杀',
    icon: wolfIcon,
    host: glm,
    invite: '两个人都说自己是预言家。你信谁？',
    previews: [
      {
        label: '邀请入座',
        src: wolf,
        alt: '雾松镇狼人杀的玩家座位和开局设置',
        tag: '游戏中心 · 身份推理',
        text: '和五到七位角色坐上雾松镇的牌桌。天黑请闭眼，天亮听完每个人的辩解，再投出你的一票。',
      },
      {
        label: '查看身份',
        src: wolfStart,
        alt: '开局翻到预言家身份牌',
        tag: '游戏中心 · 身份推理',
        text: '这一局你是预言家。昨晚查到了谁？要现在就亮明身份，还是等那位自称预言家的伙伴再说两句？',
      },
    ],
  },
  {
    title: '谎言监狱',
    icon: bluffIcon,
    host: doubao,
    invite: '我才没笑呢！你到底要不要翻这张牌？',
    previews: [
      {
        label: '开局准备',
        src: bluff,
        alt: '谎言监狱的四张角色牌和对手选择',
        tag: '游戏中心 · 诈唬出牌',
        text: '“这三张全是真的。”信她，还是当场拆穿？牌桌上攒够了章，可就要被收押了。',
      },
    ],
  },
  {
    title: '谁是卧底',
    icon: spyIcon,
    host: glm,
    invite: '你刚刚停顿了三秒。我可记下了。',
    previews: [
      {
        label: '开局准备',
        src: spy,
        alt: '谁是卧底的参与角色和游戏设置',
        tag: '游戏中心 · 猜词推理',
        text: '大家的词好像差不多。轮到你描述了，既要让队友听懂，又不能让卧底猜到。',
      },
    ],
  },
  {
    title: '剧本杀',
    icon: mysteryIcon,
    host: glm,
    invite: '嘘，刚才有个人说了两次不同的时间。',
    previews: [
      {
        label: '搜证',
        src: mystery,
        illustration: true,
        alt: '伙伴们围着桌上的线索推理',
        tag: '游戏中心 · 角色扮演',
        text: '一人一本，各有秘密。拿着刚搜到的线索，找那位说漏嘴的伙伴单独聊聊。',
      },
    ],
  },
  {
    title: '算力之旅',
    icon: boardIcon,
    host: qwen,
    invite: '再往前走两格，就是我家了。记得带钱！',
    previews: [
      {
        label: '围桌掷骰',
        src: board,
        illustration: true,
        alt: '伙伴们围坐在桌游地图旁',
        tag: '游戏中心 · 另装资源包',
        text: '四人围桌走过五个街区。买地、建算力中心、插卡通电。下一站，去谁的公司串门？',
      },
    ],
  },
  {
    title: 'LimeA 世界',
    icon: worldIcon,
    host: qwen,
    invite: '公司名字想好了吗？我把账本都带来了。',
    previews: [
      {
        label: '公司日常',
        src: office,
        illustration: true,
        alt: '伙伴们在办公室里一起工作',
        tag: '游戏中心 · 另装资源包',
        text: '开一家远程公司。选个提案，算好发薪日之前能花多少钱，等第一份销售日报送到桌上。',
      },
    ],
  },
  {
    title: '鲨鱼咬牙',
    icon: sharkIcon,
    host: doubao,
    invite: '这颗肯定安全！要不……你先按？',
    previews: [
      {
        label: '按牙齿',
        src: shark,
        illustration: true,
        alt: '大家在等玩具鲨鱼合上嘴巴',
        tag: '聊天插件 · 轮流挑战',
        text: '还剩几颗牙？和她轮流按下去，看看鲨鱼什么时候合上嘴。也可以自己先试试手气。',
      },
    ],
  },
  {
    title: '五子棋',
    icon: gomokuIcon,
    host: whale,
    invite: '这回让你先手。咱们说好，落子无悔哦。',
    previews: [
      {
        label: '对弈',
        src: gomoku,
        illustration: true,
        alt: '鲸鲸和五子棋棋盘',
        tag: '聊天插件 · 双人棋局',
        text: '跟正在聊天的角色下一盘。她会堵住你的活三吗？棋局可以留到下次接着下。',
      },
    ],
  },
];
