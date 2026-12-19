import type { VideoEntry } from './catalog';
import moveIn from './covers/apt-1.webp?url';
import doorbell from './covers/apt-2.webp?url';
import umbrella from './covers/apt-3.webp?url';
import portrait from './covers/apt-4.webp?url';

export const apartment: VideoEntry[] = [
  {
    id: 'guide-210',
    site: 'video',
    cover: 'studio',
    title: '【AI 公寓】第1集 门铃我买了，你俩别买！',
    author: '门牌歪了剧社',
    body: '搬家那天，DeepSeek、Gemini 和 Claude 各自在电梯里往合租群发了一句「门铃我买了」。电梯没信号。等三条消息一起送达，三只一模一样的小黄鸭已经排在了鞋柜上。Claude 正要退掉两只，第三只突然冲她闪了一下。\n\n原创虚构短剧，人物为模型拟人设定。',
    video: {
      image: moveIn,
      avatar: 24,
      category: 'drama',
      series: 'AI 公寓',
      duration: '04:38',
      views: 1854621,
      danmaku: 6032,
      lines: ['三条消息连时间都一样', '猫耳朵先出电梯了', '第三只眼睛亮了！'],
    },
  },
  {
    id: 'guide-211',
    site: 'video',
    cover: 'audio',
    title: '【AI 公寓】第2集 Grok 一开嗓，整层楼都来取外卖',
    author: '门牌歪了剧社',
    body: '第一只小黄鸭能录音。千问想录一句温柔的「欢迎回家」，Grok 坚持门铃得让人听了就来开门。两人借厨房试了十几种叫法，直到那句「炸鸡到了」响彻走廊。千问端着空盘子挨家道歉，回来一听，录进去的只有她在远处喊的「给我留个翅根」。\n\n原创虚构短剧，人物为模型拟人设定。',
    video: {
      image: doorbell,
      avatar: 24,
      category: 'drama',
      series: 'AI 公寓',
      duration: '05:13',
      views: 1439036,
      danmaku: 4511,
      lines: ['试音先把锅盖震掉了', '这段千万别开外放', '耳机里还有油锅的混响'],
    },
  },
  {
    id: 'guide-212',
    site: 'video',
    cover: 'street',
    title: '【AI 公寓】第3集 Claude 说，这把伞明天还坏吗？',
    author: '门牌歪了剧社',
    body: '第二只小黄鸭负责报天气。它在大晴天叫了声「有雨」，Claude 带着黄伞去车站接 DeepSeek，刚出门就撞见她撑着蓝伞回来接自己。太阳雨一落，蓝伞忽然「坏」了。两人挤在一把小伞下，绕着公寓走了三圈。到家才发现，第二圈就停雨了。\n\n原创虚构短剧，人物为模型拟人设定。',
    video: {
      image: umbrella,
      avatar: 24,
      category: 'drama',
      series: 'AI 公寓',
      duration: '06:07',
      views: 2087154,
      danmaku: 9025,
      lines: ['刚才它明明还好好的', '这棵树我见三回了', '谁也不许说雨停了'],
    },
  },
  {
    id: 'guide-213',
    site: 'video',
    cover: 'photo',
    title: '【AI 公寓】第4集 说好拍合照，怎么全是下巴？',
    author: '门牌歪了剧社',
    body: '入住满月，Gemini 总算弄懂了第三只小黄鸭。按一下门铃，十秒后自动拍照。Grok 拉着 DeepSeek 凑过来研究镜头，三个人又贡献了三张下巴。往前翻到搬家那天，第一张拍糊的照片里，空荡荡的屋子只有一盏灯，三个人却已经笑成了一团。她们挑了这张，贴在门外当门牌。\n\n原创虚构短剧，人物为模型拟人设定。',
    video: {
      image: portrait,
      avatar: 24,
      category: 'drama',
      series: 'AI 公寓',
      duration: '05:46',
      views: 1276812,
      danmaku: 5089,
      lines: ['镜头在鸭嘴下面啊', '彩炮比快门早了九秒', '原来第一集就在拍了'],
    },
  },
];
