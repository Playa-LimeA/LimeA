/**
 * 占位前端用的演示数据：5 人局的座位、两组词和写好的台词与投票倾向。
 * 接入后台后由对局视图和推送事件替换，界面组件不依赖这里的具体内容。
 */

export interface DemoSeat {
  id: string;
  name: string;
  color: string;
  isUser?: boolean;
  /** 开局页座位下展示：这位角色用的模型和音色（null 表示未绑定音色）。 */
  model: string;
  voice: string | null;
}

export interface DemoRound {
  describe: Record<string, string>;
  statement: Record<string, string>;
  /** 投票倾向：按顺序选第一个还能投的人；reason 只在投给第一选择时使用。 */
  votes: Record<string, { prefs: string[]; reason: string }>;
}

export interface DemoPair {
  civilian: string;
  undercoverWord: string;
  undercover: string[];
  rounds: DemoRound[];
  /** 平票时并列者补的一句描述。 */
  tie: Record<string, string>;
}

export const USER_ID = 'you';

export const DEMO_SEATS: DemoSeat[] = [
  { id: USER_ID, name: '你', color: '#e2b04a', isUser: true, model: '', voice: null },
  { id: 'aoi', name: '小葵', color: '#f08a6c', model: 'DeepSeek Flash', voice: '温柔少女' },
  { id: 'jay', name: '阿杰', color: '#6cc3a0', model: 'DeepSeek Flash', voice: '沉稳青年' },
  { id: 'mira', name: '米拉', color: '#a98cf0', model: 'Claude Sonnet', voice: null },
  { id: 'ning', name: '阿柠', color: '#7fb4f0', model: 'DeepSeek Flash', voice: '元气少女' },
];

export const DEMO_PAIRS: DemoPair[] = [
  {
    civilian: '饺子',
    undercoverWord: '包子',
    undercover: ['mira'],
    rounds: [
      {
        describe: {
          aoi: '过年的时候一家人围着一起包。',
          jay: '蘸醋最好吃。',
          mira: '早餐店门口经常能看到。',
          ning: '有的人喜欢煎着吃。',
        },
        statement: {
          aoi: '米拉那句有点宽，早餐店卖的东西可多了。',
          jay: '我觉得大家说的都对得上，先听听再说。',
          mira: '早餐吃这个很正常啊，阿杰说得太含糊了。',
          ning: '阿杰“都对得上”这句像在划水。',
        },
        votes: {
          aoi: { prefs: ['jay', 'mira'], reason: '他一直在附和，没给信息。' },
          jay: { prefs: ['mira', 'aoi'], reason: '早餐店这个说法不太对。' },
          mira: { prefs: ['jay', 'aoi'], reason: '他的描述最不具体。' },
          ning: { prefs: ['jay', 'mira'], reason: '划水嫌疑最大。' },
        },
      },
      {
        describe: {
          aoi: '捏好的样子像个小元宝。',
          mira: '一口咬下去里面有馅。',
          ning: '皮要擀得薄一点才好。',
        },
        statement: {
          aoi: '米拉两轮都没说形状，我更怀疑她了。',
          mira: '有馅不对吗？小葵你是不是急了。',
          ning: '我站小葵，米拉说得太保险。',
        },
        votes: {
          aoi: { prefs: ['mira', 'ning'], reason: '两轮都避开了形状。' },
          mira: { prefs: ['aoi', 'ning'], reason: '她带节奏带得太快了。' },
          ning: { prefs: ['mira', 'aoi'], reason: '描述一直很保险。' },
        },
      },
    ],
    tie: {
      aoi: '我说的就是捏出来的形状，没别的意思。',
      mira: '馅料这件事大家应该都认同吧。',
      ning: '我的皮薄论点不变。',
    },
  },
  {
    civilian: '牛奶',
    undercoverWord: '豆浆',
    undercover: [USER_ID],
    rounds: [
      {
        describe: {
          aoi: '早上热一杯喝最舒服。',
          jay: '可以拿来泡麦片。',
          mira: '超市冷柜里一排一排的。',
          ning: '小时候学校每天发一盒。',
        },
        statement: {
          aoi: '都挺像的，我先听听大家怎么说。',
          jay: '阿柠“学校每天发”很具体，我信她。',
          mira: '有一句跟大家方向不太一样，我记下了。',
          ning: '我也觉得有人说的不是同一个东西。',
        },
        votes: {
          aoi: { prefs: [USER_ID, 'jay'], reason: '你那句跟我们的方向不一样。' },
          jay: { prefs: [USER_ID, 'mira'], reason: '感觉你在描述别的东西。' },
          mira: { prefs: ['jay', USER_ID], reason: '阿杰站队站得太快。' },
          ning: { prefs: [USER_ID, 'mira'], reason: '我跟着第一感觉走。' },
        },
      },
    ],
    tie: {
      aoi: '我说的就是早餐那一杯。',
      jay: '泡麦片这点我坚持。',
      mira: '冷柜里确实一排一排的。',
      ning: '学校发的那种，没错。',
    },
  },
];

export const FALLBACK_DESCRIBE = [
  '我还是那个意思，和上一轮差不多。',
  '换个角度说，它挺常见的。',
  '这个大家应该都吃过或者见过。',
  '我说个细节，它通常是热的。',
];

export const FALLBACK_STATEMENT = [
  '再听一轮，我还没想好。',
  '我觉得问题出在说得最含糊的那个人身上。',
  '我先不站队。',
  '刚才那几句里有一句不太对劲。',
];

export const FALLBACK_REASON = '跟着感觉走。';
