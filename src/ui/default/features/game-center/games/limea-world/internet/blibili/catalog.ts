import type { Entry } from '../feed';
import { apartment } from './apartment';
import { fanVideos } from './fandom';
import { social } from './social';
import { tutorials } from './tutorials';
import ocean from './covers/ocean.webp?url';
import claude from './covers/claude.webp?url';
import cat from './covers/cat.webp?url';
import kitchen from './covers/kitchen.webp?url';
import gemini from './covers/gemini.webp?url';
import dungeon from './covers/dungeon.webp?url';
import qwen from './covers/qwen.webp?url';
import bass from './covers/bass.webp?url';
import tokens from './covers/tokens.webp?url';
import feast from './covers/feast.webp?url';
import game from './covers/game.webp?url';
import gpt from './covers/gpt.webp?url';
import octopus from './covers/octopus.webp?url';
import street from './covers/street.webp?url';
import camera from './covers/camera.webp?url';
import rain from './covers/rain.webp?url';
import desk from './covers/desk.webp?url';
import livePhoto from './covers/live-photo.webp?url';
import liveStudio from './covers/live-studio.webp?url';
import liveStreet from './covers/live-street.webp?url';
import liveAudio from './covers/live-audio.webp?url';

export const categories = {
  ai: 'bvAI',
  fandom: 'bvFandom',
  drama: 'bvDrama',
  tutorial: 'bvTutorial',
  digital: 'bvDigital',
  satire: 'bvSatire',
  games: 'bvGames',
  music: 'bvMusic',
  food: 'bvFood',
  animals: 'bvAnimals',
  knowledge: 'bvKnowledge',
  life: 'bvLife',
  travel: 'bvTravel',
} as const;

export type VideoInfo = {
  image: string;
  // 作者在头像图集中的位置，从左上角起按行编号。
  avatar: number;
  category: keyof typeof categories;
  series?: string;
  duration: string;
  views: number;
  danmaku: number;
  lines: string[];
};

// 站内样例的热度和弹幕只供展示，不写入本局的公开动态。
export type VideoEntry = Entry & { video: VideoInfo };
const originals: VideoEntry[] = [
  {
    id: 'guide-100',
    site: 'video',
    cover: 'audio',
    title: '【原创 MV】深海来电｜DeepSeek 的海上列车',
    author: '鲸落放映厅',
    body: '列车广播响了三遍，终点站却一直在往海里退。DeepSeek 接起一通来自海底的电话，听见了自己小时候哼的旋律。最后四小节用的是老家渡轮靠岸的声音。',
    video: {
      image: ocean,
      avatar: 6,
      category: 'music',
      duration: '03:47',
      views: 1682310,
      danmaku: 6259,
      lines: ['前排售票，靠鲸一侧还有座', '戴耳机！左边真的有汽笛', '原来开头的忙音就是副歌'],
    },
  },
  {
    id: 'guide-101',
    site: 'video',
    cover: 'chip',
    title: '拜托 Claude 只改一行，回来发现整个项目都改名了',
    author: '合并请敲门',
    body: '我说把按钮往左挪两像素。Claude 先写了份迁移计划，接着给按钮建了个家族群。最后改动记录里确实只剩一行，旧项目被打成了压缩包。',
    video: {
      image: claude,
      avatar: 4,
      category: 'ai',
      duration: '08:26',
      views: 732508,
      danmaku: 1843,
      lines: ['一个压缩包算一个文件，严谨', '左移两像素，工期右移两周', '别急，还在写复盘'],
    },
  },
  {
    id: 'guide-102',
    site: 'video',
    cover: 'paper',
    title: '我辞职了，老板把辞职信按住了整整四十分钟',
    author: '橘总办公室',
    body: '平时喊名字装睡，今天刚把纸放下就来上班。拿出第二张纸以后，橘总把另一只爪子也伸出来了。第三张的时候它直接躺下了。',
    video: {
      image: cat,
      avatar: 0,
      category: 'animals',
      duration: '01:18',
      views: 2941532,
      danmaku: 4920,
      lines: ['骑缝章哈哈哈哈', '他怕你走了没人开罐头', '劳动仲裁的也是猫'],
    },
  },
  {
    id: 'guide-103',
    site: 'video',
    cover: 'studio',
    title: '照着 DeepSeek 的菜谱做夜宵，卡在了「适量」',
    author: '小鲸今天吃什么',
    body: '菜谱说煮一人份，面条适量。我特地追问了一句，这个量是按谁算的？屏幕上缓缓浮出两个字，蓝鲸。楼下三层邻居都自带碗筷上来了。',
    video: {
      image: kitchen,
      avatar: 10,
      category: 'food',
      duration: '05:49',
      views: 628019,
      danmaku: 2150,
      lines: ['鲸的胃，人的锅', '你先告诉她你多大只', '开席了喊我一下'],
    },
  },
  {
    id: 'guide-104',
    site: 'video',
    cover: 'chip',
    title: '【找不同】我和 Gemini 都找到了第六处，出题人沉默了',
    author: '像素显微镜',
    body: '规则很简单，找齐五处不同就能下班。我们从招牌数到窗户，最后连出题人眼镜里的倒影都放大看了。结果最明显的那处，只有路过的猫发现了。',
    video: {
      image: gemini,
      avatar: 12,
      category: 'ai',
      duration: '11:12',
      views: 486361,
      danmaku: 847,
      lines: ['左上角多了个加班的人', '暂停也算我赢吧', '猫猫根本没看图'],
    },
  },
  {
    id: 'guide-105',
    site: 'video',
    cover: 'street',
    title: '勇者退休后，我把地下城改成了早市',
    author: '存档名已存在',
    body: '第一个摊位租给了史莱姆卖凉粉。骷髅兵负责称重，宝箱怪管收银，最终首领五点半准时来抢特价鸡蛋。这回通关条件是拿到卫生许可证。',
    video: {
      image: dungeon,
      avatar: 21,
      category: 'games',
      duration: '18:09',
      views: 895157,
      danmaku: 3824,
      lines: ['刷新点变批发市场了', '哥布林能不能别插队', '隐藏结局是上市'],
    },
  },
  {
    id: 'guide-106',
    site: 'video',
    cover: 'audio',
    title: '把全家群语音交给通义千问 Qwen，谁说要结婚了？',
    author: '方言十级听力',
    body: '外婆连发九条方言语音，最后一条只有两秒。千问纠结了半天，我们干脆把全家叫来现场对答案。舅舅说的是下周去接货，表弟已经挑好西装了。',
    video: {
      image: qwen,
      avatar: 1,
      category: 'ai',
      duration: '06:39',
      views: 372045,
      danmaku: 1620,
      lines: ['婚车换成货车来得及吗', '外婆已经把菜买好了', '这下真成家族会议了'],
    },
  },
  {
    id: 'guide-107',
    site: 'video',
    cover: 'audio',
    title: '楼上装修第三天，我拿贝斯和电钻合了一首',
    author: '四弦邻居',
    body: '第一天我在数节拍，第二天录了鼓点，第三天接上了贝斯。最难录的是间奏，师傅总在那两小节停下来接电话。片尾收到了他的点歌。',
    video: {
      image: bass,
      avatar: 17,
      category: 'music',
      duration: '02:52',
      views: 1292710,
      danmaku: 3782,
      lines: ['混凝土摇滚', '甲方听完又加了一堵墙', '间奏是午休吗'],
    },
  },
  {
    id: 'guide-4',
    site: 'video',
    cover: 'chip',
    title: '和 DeepSeek 聊了八万字，再问她我叫什么',
    author: '上下文饲养员',
    body: '我把名字藏在第一条消息里，又聊了两天的猫和咖啡。终于要点名，她叫我拿铁。翻回去一看，第一句是我自己打的「以后叫我拿铁」。',
    video: {
      image: tokens,
      avatar: 8,
      category: 'ai',
      duration: '09:54',
      views: 968447,
      danmaku: 3674,
      lines: ['本期测试对象是 UP 主', '原来是双向失忆', '缓存命中，但人类未命中'],
    },
  },
  {
    id: 'guide-108',
    site: 'video',
    cover: 'studio',
    title: '我爸说今天就炒俩菜，转头让我去借桌子',
    author: '今晚不刷锅',
    body: '一锅炖鱼一锅排骨，确实只有俩菜。家里最大的盆只装下了葱花。隔壁叔叔端着板凳来了，跟我说他只是来还昨天借走的锅。',
    video: {
      image: feast,
      avatar: 7,
      category: 'food',
      duration: '04:21',
      views: 1870456,
      danmaku: 2115,
      lines: ['两菜一汤，汤在泳池里', '村口开始堵车了', '我带饭盒来得及吗'],
    },
  },
  {
    id: 'guide-109',
    site: 'video',
    cover: 'street',
    title: '让 DeepSeek 在空岛修铁路，第一趟车就到海底了',
    author: '鲸落放映厅',
    body: '目标是让两座空岛通车。我负责铺铁轨，DeepSeek 负责节省材料。她把终点改在了起点正下方，整条路线从此不再消耗燃料。',
    video: {
      image: game,
      avatar: 6,
      category: 'games',
      duration: '14:05',
      views: 562317,
      danmaku: 1976,
      lines: ['全程下坡，节能先锋', '欢迎乘坐自由落体号', '跟深海来电串起来了'],
    },
  },
  {
    id: 'guide-3',
    site: 'video',
    cover: 'paper',
    title: '让 GPT 把周报再缩短一点，最后只剩一个标点',
    author: '打字有回声',
    body: '从三千字开始，每轮只能追加一句「再短一点」。缩到十个字时同事说已经挺好了，但我还想看看老板会怎么回。评论区猜对了，他回了一个问号。',
    video: {
      image: gpt,
      avatar: 13,
      category: 'ai',
      duration: '03:14',
      views: 1021584,
      danmaku: 2882,
      lines: ['下周计划，展开讲讲', '两位高手正在交换表情', '收到。已读。略。'],
    },
  },
  {
    id: 'guide-110',
    site: 'video',
    cover: 'paper',
    title: '章鱼去体检，三颗心脏的听诊费怎么算？',
    author: '海底门诊部',
    body: '今天的挂号单是一团墨。我们请章鱼坐好，跟着一滴蓝色血液，看看它从鳃一路到腕足都经过了哪些地方。医生最后问，八只手到底把脉把哪只？',
    video: {
      image: octopus,
      avatar: 27,
      category: 'knowledge',
      duration: '07:32',
      views: 318743,
      danmaku: 934,
      lines: ['本人签字签了八次', '海底社保能报吗', '护士说先放下我的笔'],
    },
  },
  {
    id: 'guide-111',
    site: 'video',
    cover: 'street',
    title: '在海边小城只走下坡路，最后怎么回家？',
    author: '走反了也拍',
    body: '在每个路口都选更陡的下坡，从山顶一直走到海边。路上吃到了一碗冰粉，还遇见同一辆橘色单车三次。回程那段交给公交车了。',
    video: {
      image: street,
      avatar: 22,
      category: 'travel',
      duration: '12:46',
      views: 283915,
      danmaku: 651,
      lines: ['跟单车有一条感情线', '腿说谢谢公交车', '这一帧拿来当桌面了'],
    },
  },
  {
    id: 'guide-2',
    site: 'video',
    cover: 'photo',
    title: '全班合影总有人闭眼，我多拍的那一张救了场',
    author: '慢半拍照相馆',
    body: '拍到第五张，大家都笑不动了。我放下相机说了句拍完了，朋友在后排按下快门。最后印在纪念册上的，就是那张全班一起松口气的照片。',
    video: {
      image: camera,
      avatar: 25,
      category: 'life',
      duration: '05:16',
      views: 82543,
      danmaku: 216,
      lines: ['毕业那天也这么笑过', '摄影师终于入镜了', '那个打哈欠的是我'],
    },
  },
  {
    id: 'guide-1',
    site: 'video',
    cover: 'audio',
    title: '【雨夜电台】窗外在下雨，磁带刚好翻到 B 面',
    author: '凌晨零点七',
    body: '收音机调到两个台之间，混进一段听不清的晚安。今晚没有人声导播，只有屋檐滴水、翻书和磁带到头的咔哒声。',
    video: {
      image: rain,
      avatar: 18,
      category: 'music',
      duration: '58:27',
      views: 526037,
      danmaku: 1742,
      lines: ['这里是凌晨一点的自习室', '明天见，陌生人', '猫在左耳打呼噜'],
    },
  },
  {
    id: 'guide-0',
    site: 'video',
    cover: 'studio',
    title: '桌面改造花了 19 块，最贵的是那杯咖啡',
    author: '迟到的台灯',
    body: '把闲置的抽屉竖起来当搁板，键盘线从旧票夹里穿过去。花了两小时藏好充电线，一坐下来又把它找了二十分钟。',
    video: {
      image: desk,
      avatar: 19,
      category: 'life',
      duration: '06:08',
      views: 197245,
      danmaku: 489,
      lines: ['收纳的最高境界是找不到', '我桌上也有同款杯子', '求出七天后返图'],
    },
  },
];

// 分组交替排入推荐，不改变各组内部的集数顺序。分区和搜索也使用这份列表。
const groups = [
  originals.filter((_, i) => i % 2 === 0),
  fanVideos,
  apartment,
  tutorials,
  social,
  originals.filter((_, i) => i % 2 === 1),
];
const rows = Math.max(...groups.map((group) => group.length));
export const videoEntries = Array.from({ length: rows }, (_, i) =>
  groups.flatMap((group) => group.slice(i, i + 1)),
).flat();

const liveCovers = {
  photo: livePhoto,
  studio: liveStudio,
  street: liveStreet,
  audio: liveAudio,
  chip: desk,
  paper: liveStudio,
};
export function videoImage(item: Entry) {
  return item.post?.image ?? item.video?.image ?? liveCovers[item.cover];
}
