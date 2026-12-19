import type { Entry } from '../feed';
import cookie from './covers/cookie.webp?url';
import shop from './covers/shop.webp?url';
import whale from './covers/whale.webp?url';
import dumpling from './covers/dumpling.webp?url';
import busker from './covers/busker.webp?url';
import train from './covers/train.webp?url';
import keys from './covers/keys.webp?url';
import dog from './covers/dog.webp?url';
import gemini from './covers/gemini.webp?url';
import noodle from './covers/noodle.webp?url';
import basket from './covers/basket.webp?url';
import ramen from './covers/ramen.webp?url';
import duck from './covers/duck.webp?url';
import rain from './covers/rain.webp?url';
import silk from './covers/silk.webp?url';
import stars from './covers/stars.webp?url';
import grok from './covers/grok.webp?url';
import street from '../blibili/covers/street.webp?url';
import bells from '../forum/photos/fans-ducks.webp?url';
import tape from '../forum/photos/city-tape.webp?url';
import desk from '../forum/photos/maker-before.webp?url';
import pier from '../forum/photos/fans-fishing.webp?url';
import clay from '../forum/photos/fans-figure.webp?url';

export const topics = {
  games: 'dyGames',
  anime: 'dyAnime',
  music: 'dyMusic',
  food: 'dyFood',
  theater: 'dyTheater',
  life: 'dyLife',
  travel: 'dyTravel',
  pets: 'dyPets',
  tech: 'dyTech',
} as const;
export type ShortInfo = {
  topic: keyof typeof topics;
  image: string;
  minutes: number;
  duration: string;
  likes: number;
  tags: string[];
  comments: [name: string, text: string][];
};

export const shortEntries: Entry[] = [
  {
    id: 'guide-500',
    site: 'shorts',
    cover: 'studio',
    author: '门牌歪了剧社',
    title: 'DeepSeek 烤的曲奇就这一块糊了，Claude 笑了整整三分钟',
    body: '大家都说这一盘里最黑的那只小鲸鱼最像她。DeepSeek 气得抱着它上楼，Claude 跟在后面敲门，说剩下那盘她也烤糊了。',
    short: {
      topic: 'anime',
      image: cookie,
      minutes: 51,
      duration: '01:19',
      likes: 271429,
      tags: ['AI公寓', '鲸鱼饼干'],
      comments: [
        ['冰箱三层', '她明明在哭，饼干还在笑'],
        ['夏天打盹', '窗边那只鸭！你们还留着那个门铃！'],
        ['一锅橙子', 'Claude 那句「这是深烘」把我说服了'],
      ],
    },
  },
  {
    id: 'guide-501',
    site: 'shorts',
    cover: 'photo',
    author: '便利店晚班阿荷',
    title: '为了不让橘猫睡收银台，老板给它排了个早班',
    body: '早上六点开门，七点这位店长才来。刚按响服务铃，它就把爪子伸到我面前。我以为要击掌，原来是等我交猫条。',
    short: {
      topic: 'pets',
      image: shop,
      minutes: 29,
      duration: '00:23',
      likes: 81664,
      tags: ['猫咪打工', '萌宠'],
      comments: [
        ['热豆浆', '它怎么戴着帽子还能把耳朵藏进去'],
        ['汽水买一送一', '所以谁上晚班'],
        ['两元一张', '我见过它午休，直接休到关店'],
      ],
    },
  },
  {
    id: 'guide-502',
    site: 'shorts',
    cover: 'chip',
    author: '东渡口等船',
    title: '我在《长风渡口》捏了俩小时的脸，刚出门就错过一整座城',
    body: '开局听见三声钟响，以为在报时，就继续捏脸了。等我冲出山门，背着新手村的鲸鱼已经飞出去两里地。',
    short: {
      topic: 'games',
      image: whale,
      minutes: 88,
      duration: '00:47',
      likes: 133788,
      tags: ['游戏实况', '飞鲸'],
      comments: [
        ['读档重来', '你等等，它绕世界一圈会回来的'],
        ['只捏鼻子', '下一班是明年春天'],
        ['东门搬运工', '选了渔民出身的我已经在鲸背钓了六条鱼'],
      ],
    },
  },
  {
    id: 'guide-503',
    site: 'shorts',
    cover: 'photo',
    author: '一筷子家常',
    title: '我爸煎饺子非要连着端，今天终于知道他为啥买了俩盘子',
    body: '一个扣在锅上翻过来，另一个给我装边上碎下来的冰花。我说爸我都二十六了，他说二十六就不爱吃脆边了？',
    short: {
      topic: 'food',
      image: dumpling,
      minutes: 148,
      duration: '00:56',
      likes: 42670,
      tags: ['冰花煎饺', '家常菜'],
      comments: [
        ['晒太阳的葱', '看到最后一句很想回家了'],
        ['凉皮不加蒜', '我家最爱吃边的已经六十了'],
        ['蘸碟呢', '我愿意负责洗锅，给我留两片'],
      ],
    },
  },
  {
    id: 'guide-504',
    site: 'shorts',
    cover: 'audio',
    author: '阿梨把吉他背好',
    title: '收摊前的最后一首原创，卖烤串的叔叔终于敢跟着唱了',
    body: '来这条街第三周，才发现每天第一个到的大叔已经会唱整首。今天唱到第二段我忘词了，他隔着一排凳子举着一把烤串替我救场。',
    short: {
      topic: 'music',
      image: busker,
      minutes: 730,
      duration: '02:11',
      likes: 216628,
      tags: ['街头弹唱', '原创音乐'],
      comments: [
        ['大喜的夜宵', '我在现场，他还顺手翻了个面'],
        ['天台有风', '烤串叔高音真稳啊'],
        ['西瓜最中间', '想听吉他独奏版！'],
      ],
    },
  },
  {
    id: 'guide-505',
    site: 'shorts',
    cover: 'street',
    author: '窗边座位',
    title: '原来小火车开上海的时候，车厢里的人真的会一起安静下来',
    body: '隧道里小朋友问了八遍还有多久。过桥的十几秒没人说话，桥那头奶奶轻轻说了句，我还以为这辈子见不到海呢。',
    short: {
      topic: 'travel',
      image: train,
      minutes: 261,
      duration: '00:36',
      likes: 396050,
      tags: ['海边慢车', '旅行'],
      comments: [
        ['路过山腰', '快进到第九秒听到风了'],
        ['雨停了再走', '我坐过反方向，一头扎进晚霞'],
        ['拎着小马扎', '给奶奶留靠窗的位置'],
      ],
    },
  },
  {
    id: 'guide-506',
    site: 'shorts',
    cover: 'chip',
    author: '键帽失物处',
    title: '给回车键养了只水母，每次交稿都像把手伸进海里',
    body: '透明树脂里那几根须是用细铜线弯的。以为最难的是做触手，装完一敲才发现，水母太胖，把旁边两个键一起按了。',
    short: {
      topic: 'tech',
      image: keys,
      minutes: 396,
      duration: '00:39',
      likes: 16213,
      tags: ['机械键盘', '桌搭'],
      comments: [
        ['回车换行', '按一下就能发三次消息了'],
        ['银轴不吵', '挪到退出键试试'],
        ['仙人掌浇水日', '这灯熄了也漂亮吗'],
      ],
    },
  },
  {
    id: 'guide-508',
    site: 'shorts',
    cover: 'studio',
    author: '猫语六级听力',
    title: '哈基咪采访哈基咪，Gemini 问了五遍贵姓，它只肯叫老吴',
    body: '奶牛猫隔着纱窗喊了半天，楼下吴师傅一探头，它突然夹着嗓子喵了一声。Gemini 捧着话筒愣在原地，刚才那些字白学了。',
    short: {
      topic: 'anime',
      image: gemini,
      minutes: 74,
      duration: '00:31',
      likes: 440981,
      tags: ['AI', '哈基咪', '老吴'],
      comments: [
        ['纱窗批发部', '这单采访给我们干成售后了'],
        ['罐头记账员', '老吴那句哎比鼓点都准'],
        ['路口听风', '它冲吴师傅说的是老师好吧哈哈哈'],
      ],
    },
  },
  {
    id: 'guide-507',
    site: 'shorts',
    cover: 'photo',
    author: '大福走村口',
    title: '给摩托车装了个边斗，第一位乘客比我还会看镜头',
    body: '车停在村口修了半天，围巾被风吹得直飞。大福坐进边斗，抬下巴、找光，一条过。我在后面推了八遍都没入镜。',
    short: {
      topic: 'pets',
      image: dog,
      minutes: 481,
      duration: '00:29',
      likes: 53818,
      tags: ['萨摩耶', '乡间小路'],
      comments: [
        ['狗毛织毛衣', '谁给它配的飞行员眼镜'],
        ['今天不晕车', '它好像闻见隔壁村开饭了'],
        ['打气筒', '这车没动我先感到自由了'],
      ],
    },
  },
  {
    id: 'guide-509',
    site: 'shorts',
    cover: 'photo',
    author: '胡同小饭桌',
    title: '说好就吃一根面，姥姥从厨房一直扯到了院里',
    body: '早上赶车说吃一根就好。姥姥点点头，喊我舅去院里接一下。我到车站拆开饭盒，拿筷子挑了半天没找到第二根。',
    short: {
      topic: 'food',
      image: noodle,
      minutes: 1620,
      duration: '00:54',
      likes: 158297,
      tags: ['手工面', '家乡味道'],
      comments: [
        ['醋坛子', '你舅是不是也得靠臂展吃饭'],
        ['北门大葱', '那个笑，姥姥早算好了'],
        ['想吃热的', '我家那位也是，一口饭是她说了算'],
      ],
    },
  },
  {
    id: 'guide-510',
    site: 'shorts',
    cover: 'street',
    author: '河东场边记者',
    title: '全村等他扣这一球，最后最响的还是他妈那句「鞋！」',
    body: '最后一攻，助跑、起跳、扣进。大家都在叫，只有他妈发现右脚鞋飞了。镜头转回场边，鞋已经稳稳落进奖品筐里。',
    short: {
      topic: 'life',
      image: basket,
      minutes: 190,
      duration: '01:02',
      likes: 91124,
      tags: ['村赛', '篮球'],
      comments: [
        ['过人不运球', '这算三分还是两分'],
        ['河边卖瓜的', '奖品是俩西瓜，我帮他拎出来的'],
        ['小于同学', '捡鞋那小孩启动得真快'],
      ],
    },
  },
  {
    id: 'guide-511',
    site: 'shorts',
    cover: 'chip',
    author: '小满做游戏',
    title: '我的像素面馆只在雨天开门，因为客人怕被晒没了',
    body: '做了个叫《雨夜加面》的小游戏。小幽灵排队不说话，只把空碗推过来。今天我给最后一位多放了颗蛋，它悄悄把伞留在柜台边。',
    short: {
      topic: 'games',
      image: ramen,
      minutes: 342,
      duration: '01:38',
      likes: 73542,
      tags: ['独立游戏', '像素画'],
      comments: [
        ['像素格子', '窗户里那只给人添汤的手也做了动画！'],
        ['路灯管理局', '太阳出来是不是要放假'],
        ['一枚溏心蛋', '我愿意在这里洗一晚上的碗'],
      ],
    },
  },
  {
    id: 'guide-512',
    site: 'shorts',
    cover: 'photo',
    author: '芦苇塘观察站',
    title: '小鸭子上错车了，水豚愣是把它送到对岸',
    body: '岸边那串小黄鸭排队下水，最小一只把旁边的水豚当成了台阶。船长眯了眯眼，改道往对岸漂。',
    short: {
      topic: 'pets',
      image: duck,
      minutes: 855,
      duration: '00:17',
      likes: 892064,
      tags: ['水豚', '小鸭'],
      comments: [
        ['阿壮没睡', '船长甚至没睁眼验票'],
        ['豆腐皮一张', '车票一片菜叶，记妈妈账上'],
        ['栗子球', '它俩在水里的倒影也太乖了'],
      ],
    },
  },
  {
    id: 'guide-513',
    site: 'shorts',
    cover: 'street',
    author: '巷子口修车铺',
    title: '下班到家发现车筐里多只猫，又拐回去买了把最小的伞',
    body: '雨下得太大，我推着车走了一路。它在旧毛巾里露个脑袋，过水坑还知道缩回去。后来楼上阿姨认领了，说明天来店里给我补车费。',
    short: {
      topic: 'life',
      image: rain,
      minutes: 996,
      duration: '00:46',
      likes: 64218,
      tags: ['雨天', '小猫'],
      comments: [
        ['雨衣漏风', '后面那把伞好像蛋糕店装饰'],
        ['慢走不送', '猫咪专车给你五星好评'],
        ['小鱼干寄存处', '找回家太好了，别再跑丢啦'],
      ],
    },
  },
  {
    id: 'guide-514',
    site: 'shorts',
    cover: 'audio',
    author: '桂花落满袖',
    title: '原曲快结束了风才来，这十秒谁都舍不得喊停',
    body: '带着两条红绸跑了三趟园子。最后一遍音乐停了，湖面上刚好吹来一阵风，收音里是树叶声和摄影师很小声的一句「再转一圈」。',
    short: {
      topic: 'music',
      image: silk,
      minutes: 2564,
      duration: '00:41',
      likes: 78419,
      tags: ['国风舞蹈', '红叶'],
      comments: [
        ['花生牛奶', '我耳机开大了听见他说话了'],
        ['看水里', '倒影比本人慢半拍，好神奇'],
        ['秋天来信', '想看不剪辑的版本'],
      ],
    },
  },
  {
    id: 'guide-515',
    site: 'shorts',
    cover: 'chip',
    author: '手动对焦中',
    title: '延时摄影忘关帐篷灯，回来看见了一群发光的临时演员',
    body: '原本想拍一整夜银河，回去才发现前景全是萤火虫。剪掉第一百零八张的时候突然想通了，换个名字交作业吧。',
    short: {
      topic: 'tech',
      image: stars,
      minutes: 1944,
      duration: '00:53',
      likes: 30259,
      tags: ['星空摄影', '数码'],
      comments: [
        ['天亮就回', '《银河降落在脚边》'],
        ['没带快门线', '所以银河才是背景板啊'],
        ['萤火虫一号', '片酬打我卡上就行'],
      ],
    },
  },
  {
    id: 'guide-516',
    site: 'shorts',
    cover: 'studio',
    author: '蝙蝠结歪了',
    title: 'Grok 让兔子从帽子里消失，台下坐了个专门来拆台的亲爹',
    body: '首富老爹坐在第一排，认真问她能不能把刚才的账单也变没。Grok 反手一扣礼帽，账单没有了，兔子戴着一顶更贵的帽子出来了。',
    short: {
      topic: 'anime',
      image: grok,
      minutes: 624,
      duration: '01:07',
      likes: 243531,
      tags: ['AI', 'Grok', '大小姐打工记'],
      comments: [
        ['火星退票窗口', '上一集外卖的钱还没结呢'],
        ['兔子不加班', '工资结在胡萝卜里了'],
        ['借你一把斧', '她看见第二张账单的时候终于不笑了'],
      ],
    },
  },
  {
    id: 'guide-9',
    site: 'shorts',
    cover: 'street',
    author: '南风慢递',
    title: '十五秒，沿着海边走过一座城',
    body: '镜头跟着光影从街口走到防波堤。用街道、路人和海浪各做一个转场。转角那家花店开门时，刚好有一阵海风。',
    short: {
      topic: 'travel',
      image: street,
      minutes: 182,
      duration: '00:15',
      likes: 16360,
      tags: ['城市漫步', '一镜到底'],
      comments: [
        ['西街水果摊', '开头那一闪是我家招牌吧'],
        ['不用地图', '跟着镜头走居然一次没迷路'],
        ['落花会响', '那个自行车铃太巧了'],
      ],
    },
  },
  {
    id: 'guide-517',
    site: 'shorts',
    cover: 'studio',
    author: '门牌歪了剧社',
    title: '室友给小黄鸭门铃录了三句欢迎回家，只有一句能让人开门',
    body: 'Gemini 录的「欢迎回家」没人答，Grok 录的「外卖到了」只有隔壁开了门。DeepSeek 叹气按下最后一只鸭，电费谁还没转？三扇房门一起开了。',
    short: {
      topic: 'theater',
      image: bells,
      minutes: 313,
      duration: '00:49',
      likes: 87728,
      tags: ['AI公寓', '合租喜剧'],
      comments: [
        ['门铃电池批发', '屋里那三扇门的速度是对齐过吗'],
        ['左邻右舍', '隔壁今晚又白等了一顿'],
        ['画鱼的笔', '最后那句电费是原声吗'],
      ],
    },
  },
  {
    id: 'guide-10',
    site: 'shorts',
    cover: 'audio',
    author: '磁带翻到背面',
    title: '声音挑战 · 猜猜这是哪里',
    body: '关掉画面，只保留三段环境声。你能听出这是清晨的哪条街吗？铁门升起，炉子点着，接着有人朝二楼喊了一声，不放香菜！',
    short: {
      topic: 'music',
      image: tape,
      minutes: 358,
      duration: '00:26',
      likes: 8099,
      tags: ['城市采样', '环境声'],
      comments: [
        ['早餐摊前排', '最后一句暴露了，就是老桥边的馄饨店'],
        ['电台路口', '第三秒是不是还有一辆自行车'],
        ['盐汽水没气', '老板每次都能听到我说不放葱，还是会放'],
      ],
    },
  },
  {
    id: 'guide-518',
    site: 'shorts',
    cover: 'studio',
    author: '只动了俩像素',
    title: 'Claude 请我拍桌面改造前后对比，我把两张原图发反了',
    body: '它把我的理线成果评价为「适当松绑，让每根线都能自在呼吸」。我把图换回来，它说「看得出来你终于下定决心了」。',
    short: {
      topic: 'theater',
      image: desk,
      minutes: 804,
      duration: '00:33',
      likes: 25093,
      tags: ['AI', 'Claude', '桌搭'],
      comments: [
        ['数据线打结', '好赖话都让她说了'],
        ['只用蓝牙', '有根线从头到尾都没插上'],
        ['工位在对面', '可以把鼠标还我了吗'],
      ],
    },
  },
  {
    id: 'guide-519',
    site: 'shorts',
    cover: 'chip',
    author: '鱼竿耐久为零',
    title: '钓了一晚上才发现，最后一班船是我自己叫回来的',
    body: '挂着铃铛，每次抛竿都会把船叫回来。摘下来等一个黄昏，邮差鱼终于肯咬钩了。它给我带了封自己写的信，我读完又默默把信塞了回去。',
    short: {
      topic: 'games',
      image: pier,
      minutes: 419,
      duration: '00:59',
      likes: 29571,
      tags: ['游戏攻略', '潮汐邮局'],
      comments: [
        ['湿袜子收购', '恭喜吧友毕业！'],
        ['七色线不够', '七个袜子你还在吗'],
        ['鲫鱼豆腐汤', '我以为船长就是喜欢我'],
      ],
    },
  },
  {
    id: 'guide-520',
    site: 'shorts',
    cover: 'street',
    author: '黏土掉进茶杯',
    title: '我妹在画板上画了只鲸鱼，我花一下午捏了条差不多的',
    body: '原计划只捏怀里那只小蓝鲸，放在桌上又觉得它自己太孤单。于是从发箍开始，一点点把抱它的人也捏了出来。',
    short: {
      topic: 'life',
      image: clay,
      minutes: 117,
      duration: '00:43',
      likes: 59153,
      tags: ['AI', 'DeepSeek', '手作'],
      comments: [
        ['蘸水笔没水', '破案了，我说我蓝色颜料去哪了'],
        ['手残星游客', '头发的渐变也捏出来了'],
        ['一斤泡棉', '我从贴吧那三张图一路找过来的！'],
      ],
    },
  },
];
