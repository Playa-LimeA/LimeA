/* ==========================================================================
   澄湾晨报 CHENGWAN MORNING POST — app.js
   纯原生 JS：栏目筛选、文章详情视图、热榜、订阅校验、外链拦截、toast
   ========================================================================== */

(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     1. 新闻数据（全部内联，file:// 下无需任何请求）
     ------------------------------------------------------------------------ */

  var ARTICLES = [
    {
      id: 'sunny-328',
      category: '要闻',
      tag: '第 328 个晴天',
      title: '连续第 328 个晴天，澄湾人把日子过成了从从容容、游刃有余',
      summary: '清晨六点，青柠港的集市准时开张，面包出炉、柑橘上架、海风刚好三级。气象台说，明天还是晴。对这座小城来说，“刚刚好”早已不是运气，而是一种需要认真维护的日常。',
      author: '沈知夏',
      authorRole: '本报记者',
      date: '2026-12-21',
      readTime: '6 分钟',
      image: 'images/lead.jpg',
      imageW: 1600,
      imageH: 799,
      imageAlt: '晨光里的澄湾海滨集市：彩色房屋之间摆满面包、柑橘与鲜花，人们不紧不慢地挑选，远处是晴空与大海',
      imageCaption: '晨光里的青柠港晨间集市。面包六点整出炉，海风刚好三级。　摄影 / 本报记者 沈知夏',
      tags: ['晴天', '青柠港', '集市', '刚刚好'],
      body: [
        '清晨五点五十分，青柠港的晨间集市已经醒了。面包房的第一炉吐司在六点整出炉，柑橘堆成小山，花摊上的洋桔梗还带着水珠。海面平得像一块刚擦过的玻璃，阳光从彩色屋顶之间斜斜地铺下来，把整条街照得刚刚好——不刺眼，也不吝啬。',
        '这是澄湾连续第 328 个晴天。市气象台的记录本上，这一栏整齐得像印刷体：晴，24°C，海风 3 级，能见度 20 公里。“有市民问我们，是不是把‘雨’字从键盘上扣掉了，”值班预报员周岚笑着说，“真没有。它就是不下雨，我们也没办法。”',
        '集市上的人似乎并不着急。卖花的陈阿姨一边修剪枝叶，一边和熟客聊昨晚的电视剧；买菜的年轻人排在队伍里，没有人低头看表。被问起最近忙不忙，在附近上班的程序员小林想了想：“谈不上不吃压力，就是事情都在该完成的时候完成了。从从容容、游刃有余，大概就是这个意思。”',
        '这种从容并非凭空而来。环卫工人五点半完成第一轮清扫，公交司机在首班车前十分钟到岗，摊主们约定好不使用扩音喇叭。零事故、零投诉、零迟到——这些数字连续多年挂在市政厅的公示栏上，本地人早已习以为常，倒是外地游客常常掏出手机拍个不停，嘴里念叨着“尊嘟假嘟”。',
        '太阳升高了一些，集市渐渐热闹起来。有人拎着面包和花往海边走，有人坐在台阶上吃完一只刚出炉的可颂，再打包一袋柑橘带给同事。明天，这里还会照常开张；后天也是。在澄湾，晴天不是需要许愿的事，而是一件被大家认认真真过好的日常。'
      ]
    },
    {
      id: 'library-late',
      category: '民生',
      tag: '夜间开放',
      title: '澄湾图书馆延长开放至 22:30，早八人和夜猫子都坐得下了',
      summary: '从本周起，面朝大海的阅览室把闭馆音乐往后挪了两个小时。馆方说，不是卷，是想让下班晚的人也能有一张靠窗的桌子。',
      author: '顾南乔',
      authorRole: '本报记者',
      date: '2026-12-20',
      readTime: '5 分钟',
      image: 'images/library.jpg',
      imageW: 1600,
      imageH: 1066,
      imageAlt: '海边图书馆阅览室内景：拱形落地窗外是晴空与海面，读者坐在绿色台灯下安静看书',
      imageCaption: '延长开放后的三楼阅览室，绿色台灯与海面一起亮到夜里。　摄影 / 本报记者 顾南乔',
      tags: ['图书馆', '夜读', '民生'],
      body: [
        '晚上九点，澄湾图书馆三楼的阅览室依然亮着灯。四扇拱形落地窗外，海面把最后一缕天光折进屋里，绿色台灯一盏一盏亮着，翻书声比海浪还轻。从 12 月 15 日起，这里的闭馆时间由 20:30 延长至 22:30。试运行第一周，晚间入馆人数比上月同期多了近一倍。',
        '“以前六点半下班，紧赶慢赶也只能在门口看一眼。”在潮汐大道上班的读者小唐说。她是典型的“早八人”，早上挤专列，晚上想找个安静地方待一会儿，“现在终于不用匆匆忙忙、连滚带爬地赶闭馆了。”她把电脑合上，换成一本书，说这叫给自己留一点活人感。',
        '馆方介绍，延长开放并非简单“加班”。晚间时段增派了两名馆员，开放区域集中在一楼新书区和三楼阅览室，空调温度与灯光亮度都做了单独设定。至于为什么不干脆 24 小时开放，馆长许闻的回答很澄湾：“大家都要睡觉的呀。睡好了，明天才看得进去书。”',
        '也有读者担心晚间人多会吵。试运行一周的留言簿上，出现频率最高的一条建议是“请继续保持安静”，而出现频率最高的表扬是“台灯很暖”。馆方表示，若试运行顺利，22:30 将作为固定闭馆时间保留下去；靠窗的座位依旧先到先得，不接受预订，也没有人插队。'
      ]
    },
    {
      id: 'harbor-lantern',
      category: '文体',
      tag: '旧码头灯会',
      title: '旧码头灯会今晚亮灯：一盏灯，等一个刚刚好的人',
      summary: '328 盏手工灯笼沿栈桥一路挂到海中央，今年灯会的主题只有四个字——“刚好遇见”。灯会持续至元旦，每晚 18:00 准时亮灯。',
      author: '温以宁',
      authorRole: '本报记者',
      date: '2026-12-21',
      readTime: '4 分钟',
      image: 'images/harbor.jpg',
      imageW: 1600,
      imageH: 799,
      imageAlt: '旧码头灯会夜景：暖黄灯笼沿木栈桥一路延伸，海面倒映着灯火与烟花',
      imageCaption: '亮灯后的旧码头，328 盏手工灯笼沿栈桥一路延伸到海中央。　摄影 / 本报记者 温以宁',
      tags: ['旧码头', '灯会', '手工灯笼'],
      body: [
        '傍晚六点整，旧码头的第一盏灯亮起，随后是第二盏、第十盏、第一百盏。暖黄色的光沿着木栈桥一路铺向海面，像有人把一条星河轻轻放在了水上。今年的旧码头灯会以“刚好遇见”为主题，共悬挂 328 盏手工灯笼，全部由本地居民和中小学生制作。',
        '灯会现场没有主持人喊倒计时，也没有剪彩仪式。灯笼是在一阵海风里“自然亮起来”的——负责合闸的电工老吴说，他只是按约定在六点推上了开关，“大家都说好了的。”栈桥两侧的摊位卖热可可、烤鱿鱼和手工姜糖，烟火气混着海水的咸味，让不少游客直呼“夯爆了”。',
        '今年最受欢迎的是挂在栈桥尽头的一盏小鱼灯，通体天蓝，鱼身被孩子们涂得圆滚滚的。它原本不在设计图里，是珊瑚湾的小朋友集体“手搓”出来的作品，被网友拍照发到网上后，意外成了灯会的显眼包，不少人专程赶来和它合影。',
        '“灯会办了十二年，每年都有人问，能不能多挂一点、晚一点熄。”灯会组织者、白堤街道文化站站长林栖说，“但我们觉得，刚刚好就够了。留一盏灯，等一个刚刚好的人。”',
        '据了解，灯会将持续至 2027 年 1 月 1 日，每晚 18:00 亮灯、22:00 熄灯，如遇雨天顺延——当然，在澄湾，这一条大概永远用不上。主办方提醒市民尽量乘坐 1 号线电车前往，旧码头周边不设临时停车位。'
      ]
    },
    {
      id: 'tide-express',
      category: '交通',
      tag: '早八专列',
      title: '潮汐交通 1 号线增开早八专列，通勤路上也能松弛感拉满',
      summary: '工作日 7:00 至 8:30，薄荷绿电车加密至 6 分钟一班，车厢里还多了放书包的挂钩和一杯“刚刚好”的温水。潮汐交通提醒：专列不等人，但会等你坐稳。',
      author: '陆行舟',
      authorRole: '本报记者',
      date: '2026-12-19',
      readTime: '4 分钟',
      image: 'images/tram.jpg',
      imageW: 1600,
      imageH: 1066,
      imageAlt: '薄荷绿复古电车行驶在开满鲜花的海滨街道上，远处是晴空与大海',
      imageCaption: '薄荷绿 1 号线电车驶过潮汐大道，车窗外是开满三角梅的街道与海。　摄影 / 本报记者 陆行舟',
      tags: ['潮汐交通', '早八专列', '电车'],
      body: [
        '早上七点四十分，潮汐大道站。薄荷绿色的 1 号线电车沿着开满三角梅的街道缓缓进站，车门打开，站台上的人不推不挤，依次上车。从本周一起，潮汐交通（tide.world）在 1 号线增开“早八专列”，工作日 7:00 至 8:30 期间发车间隔由 10 分钟缩短至 6 分钟，专门服务赶在八点前抵达青柠港与白堤路一带的上班族和学生。',
        '“以前错过一班，就要开始匆匆忙忙、连滚带爬。”在珊瑚湾读高三的阿禾说。现在她可以多睡十二分钟，还能在车上吃完一个饭团。记者在车厢里看到，新投用的列车加装了小件行李挂钩、无线充电板和一排靠窗的单人座，车窗擦得很干净，海面在窗外一帧一帧地往后退。',
        '潮汐交通运营部负责人介绍，早八专列并非简单加开班次。调度中心同步调整了沿线 7 个路口的信号配时，确保电车通过时“刚好是绿灯”。试运行三天，1 号线早高峰准点率达到 100%，车厢平均满载率维持在 68%——“不挤，也不空，刚刚好。”',
        '也有乘客提出，希望晚间班次同样加密。对此，潮汐交通在官网回应：正在认真研究，“请给手搓排班表的调度员一点时间”。据介绍，专列车厢内还试点提供免费温水，乘客自带杯子即可接取。更多线路与时刻信息，可在 tide.world 查询。'
      ]
    },
    {
      id: 'tidemind-assistant',
      category: '科技',
      tag: '小汐 3.0',
      title: '汐灵智能发布新一代生活助理：网友直呼“夯爆了”，也有人说“已老实，求放过”',
      summary: '这款名叫“小汐”的助理能根据天气提醒带伞——虽然澄湾人从不需要伞——还会在你想熬夜时轻轻说一句“明天也是晴天哦”。发布 24 小时，预约量突破 12 万。',
      author: '程予安',
      authorRole: '本报记者',
      date: '2026-12-18',
      readTime: '5 分钟',
      tags: ['汐灵智能', '生活助理', '小汐 3.0'],
      body: [
        '12 月 17 日下午，汐灵智能（tidemind.world）在云顶观景台下的发布厅推出新一代生活助理“小汐 3.0”。与上一代相比，新版本最大的变化是“少说话”：它能记住用户的作息、口味与情绪，却只在真正需要的时候开口。发布会现场演示中，当工作人员模拟连续加班时，小汐没有推送任何效率工具，只是把灯光调暖了一档，并建议“要不要先去阳台吹吹海风”。',
        '相关话题当晚登上澄湾本地热搜。有网友体验后留言“夯爆了，它甚至记得我不吃香菜”，也有网友表示功能太细思极恐：“它连我几点开始摸鱼都知道，已老实，求放过。”对此，汐灵智能产品负责人回应称，所有数据均在本地处理，用户可随时一键清空，“我们做的是陪伴，不是监工。”',
        '据介绍，小汐 3.0 首批接入潮汐交通、澄湾图书馆与白鲸汽水的本地服务：出门前提醒电车到站时间，借的书快到期时轻轻提醒，冰箱里的汽水快喝完时自动加入购物清单。研发团队透露，最受欢迎的功能其实很朴素——“睡前故事”。上线一周播放量已超过 30 万次，被不少用户称为新的电子榨菜。',
        '不过，也有市民保持谨慎。“我不太习惯被一个声音照顾得这么周到。”在栖鹭湾独居的退休教师陈先生说，“但转念一想，要是它真能提醒我按时吃药，好像也没什么不好。”',
        '据悉，小汐 3.0 将于下月起在澄湾全市开放公测，预约通道已在 tidemind.world 开启。汐灵智能同时宣布，将向本地学校与社区图书馆捐赠一批离线版设备，“让不想被联网的人，也能被好好照顾。”'
      ]
    },
    {
      id: 'beluga-rice-soda',
      category: '消费',
      tag: '限定口味',
      title: '白鲸汽水推出限定“白饭海盐”口味，是整活还是真香？',
      summary: '米香打底、海盐收尾，气泡在舌尖上轻轻炸开。有人喝完沉默三秒说“像回到了外婆的灶台边”，也有人坚持认为这是年度最强整活。首批 3 万瓶上架两小时售罄。',
      author: '苏禾',
      authorRole: '本报记者',
      date: '2026-12-17',
      readTime: '4 分钟',
      tags: ['白鲸汽水', '白饭海盐', '蓝色大肥鱼'],
      body: [
        '本周一，白鲸汽水（beluga.world）在青柠港、海风广场与珊瑚湾三处快闪店同步上架限定口味“白饭海盐”。瓶身依旧是标志性的蓝色大肥鱼——那只圆滚滚、永远在微笑的白鲸——只是这次它的头顶多了一碗冒着热气的白米饭。消息一出，本地社交平台先炸了：“白饭？汽水？这是哪位显眼包想出来的组合？”',
        '带着同样的疑问，记者在青柠港快闪店排了二十分钟队。第一口下去，预期中的“黑暗料理”并没有出现：前调是淡淡的米香，中段是细密的气泡，尾调由海盐轻轻收住，不甜不腻。旁边一位刚喝完的男生沉默了三秒，说：“像回到了外婆的灶台边，但不烧心。”',
        '当然，并不是所有人都被说服。有消费者在试饮后直言“尊重但不理解”，也有人把它列为“年度最强整活”。白鲸汽水品牌负责人在接受采访时笑称：“我们内部投票的时候也是五五开。最后是研发组的一位同事说，白米饭是中国人最踏实的味道，为什么不能做成汽水？大家就决定试一试。”',
        '市场给出了自己的答案：首批 3 万瓶在两小时内售罄，二手平台上甚至出现了“代排队”服务。白鲸汽水表示，将根据反馈决定是否追加生产，并提醒市民不必高价购买转手货，“如果大家真的喜欢，我们会加班做的，反正澄湾的夏天还长着呢。”',
        '至于那条蓝色大肥鱼为什么总能把整活做成生意，或许正如一位网友所说：“它不装，它只是认真地把奇怪的事情做好。”'
      ]
    },
    {
      id: 'one-person-company',
      category: '财经',
      tag: '手搓经济',
      title: '澄湾一人公司数量同比增长 42%，“手搓经济”成新风景',
      summary: '从手冲咖啡摊到独立插画工作室，越来越多澄湾人把工位搬回了家。市市场监管部门数据显示，今年新增一人有限责任公司 1,328 户，其中近三成与文创、餐饮和数字服务有关。',
      author: '方与之',
      authorRole: '本报记者',
      date: '2026-12-16',
      readTime: '6 分钟',
      tags: ['一人公司', '手搓经济', '创业'],
      body: [
        '下午三点，白堤路一间二十平方米的工作室里，插画师阿翘正在给一只帆布包描边。这是她注册“一人公司”的第三个月：没有员工，没有晨会，财务软件和一只叫“老板”的橘猫就是全部同事。“以前总觉得创业要租大办公室、拉团队、做大结果，”她笑了笑，“后来发现，一个人把手上的活干好，也是一种大结果。”',
        '阿翘不是个例。澄湾市市场监督管理局昨日发布的数据显示，截至 12 月中旬，全市今年新登记一人有限责任公司 1,328 户，同比增长 42%。从行业分布看，文创设计、餐饮零售、技术咨询和数字服务位居前列；其中约三成经营者年龄在 30 岁以下。',
        '“手搓经济的本质，是把小生意做得足够细。”澄湾学院经济系副教授贺清分析，澄湾生活成本相对平稳、通勤时间短、社区商业发达，为一人公司提供了天然的土壤。“很多经营者并不追求快速扩张，而是希望维持一种可持续的节奏——有活干，也有时间去看海。”',
        '当然，一人公司也有自己的难处。多位受访者提到，收入不稳定、社保缴纳、一个人要同时当客服和会计，都是必须面对的现实。“不吃压力是假的，但至少压力是自己选的。”经营手冲咖啡摊的阿树说，他给自己定了一条规矩：每天只出摊到下午四点，“剩下的时间，留给生活和下一批豆子。”',
        '为支持小微经营者，澄湾市已在白堤路、海风广场等地设立 6 个“一人公司服务角”，提供注册代办、记账咨询与共享会议室。市监部门表示，明年将进一步简化流程，“让想认真做点小事的人，少跑几趟腿。”'
      ]
    },
    {
      id: 'yield-at-crosswalk',
      category: '民生',
      tag: '路口礼仪',
      title: '幸福者退让：斑马线前的澄湾式礼貌，外地游客：包的',
      summary: '在澄湾，车让人不是新闻，人向车点头才是。记者在潮汐大道蹲点一小时，记录下 47 次互相礼让，没有一声喇叭。',
      author: '顾南乔',
      authorRole: '本报记者',
      date: '2026-12-15',
      readTime: '4 分钟',
      tags: ['幸福者退让', '斑马线', '礼让'],
      body: [
        '上午十点，潮汐大道与白堤路交叉口。一位推着婴儿车的女士走近斑马线，距离她还有七八米远的薄荷绿电车缓缓停下，司机抬手示意。女士快步通过，走到路中间时朝车头轻轻点了下头。没有鸣笛，没有催促，整个过程安静得像一段被调低了音量的日常。',
        '这是澄湾人熟悉的“幸福者退让”：条件更好、时间更宽裕的一方，主动让一步。在澄湾，它被延伸成了一套心照不宣的路口礼仪——车让行人，行人也体谅司机；赶时间的人先走，不赶时间的人等一等。记者在路口蹲点一小时，共记录到 47 次礼让，期间没有听到一声喇叭。',
        '来自北方的游客赵先生站在路边看了一会儿，忍不住感叹：“在我们那儿，过个马路像打仗。在这儿，大家都是‘您先请’。”被问到会不会觉得太客气，他摆摆手：“包的，这有啥，入乡随俗嘛。我已经学会朝司机点头了。”',
        '市交警部门介绍，澄湾已连续 12 年未发生路口伤亡事故，斑马线礼让率长期保持在 99% 以上。“剩下的 1%，主要是外地刚来的司机还没习惯。”一位执勤交警笑着说，“一般待上两天，就学会了。”在他看来，礼貌从来不是规定出来的，而是当每个人都愿意让一步时，路口自然就宽了。'
      ]
    },
    {
      id: 'week-still-sunny',
      category: '天气',
      tag: '未来七天',
      title: '未来一周依旧是晴，气象台：我们也没办法，它就是不下雨',
      summary: '市气象台发布未来七天预报：晴、晴、晴、晴、晴、晴、晴。最高气温 25°C，最低 18°C，海风稳定在 2 到 3 级。气象台工作人员表示，预报员这份工作，在澄湾“确实没什么挑战性”。',
      author: '沈知夏',
      authorRole: '本报记者',
      date: '2026-12-21',
      readTime: '3 分钟',
      tags: ['天气预报', '连续晴天', '328'],
      body: [
        '昨日下午，澄湾市气象台发布未来七天天气预报。预报图上，七个小太阳图标整整齐齐排成一排：晴、晴、晴、晴、晴、晴、晴。最高气温 25°C，最低气温 18°C，海风 2 到 3 级。如果不出意外，下周一将是澄湾连续第 335 个晴天。',
        '“我们也没办法，它就是不下雨。”气象台首席预报员周岚摊了摊手。她介绍，澄湾地处海湾内侧，四面环山的地形让水汽很难在这里成云致雨，加上常年稳定的高压控制，“从气象学上讲，这是可以解释的；从工作强度上讲，我们确实没什么挑战性。”',
        '不过，预报员们并没有因此闲下来。除了日常观测，气象台还负责为旧码头灯会、青柠港集市等活动提供逐小时精细化预报，并在每天清晨六点前把“今日穿衣建议”发到市政公众号上。今天的建议是：短袖加一件薄外套，海边傍晚略凉。',
        '气象台提醒市民，未来一周紫外线中等，海边活动注意防晒，早晚可适当添衣。“至于雨伞，”周岚停顿了一下，露出一个不太好意思的笑，“我们台里已经很多年没采购过了。”'
      ]
    },
    {
      id: 'blue-fat-fish',
      category: '评论',
      tag: '澄湾观察',
      title: '蓝色大肥鱼为什么成了澄湾最受欢迎的吉祥物？',
      summary: '它没有台词，不会卖萌，甚至有点胖。但无论是在白鲸汽水的瓶身上、旧码头的灯笼里，还是市民的手机壳上，这条蓝色大肥鱼总会出现。也许人们喜欢的，正是它身上那种不着急的劲儿。',
      author: '江晚',
      authorRole: '本报特约评论员',
      date: '2026-12-14',
      readTime: '5 分钟',
      tags: ['蓝色大肥鱼', '吉祥物', '评论'],
      body: [
        '如果你在澄湾街头随机拦住十个人，问他们这座城市最可爱的形象是什么，大概有八个人会提到同一条鱼——蓝色大肥鱼。它原本只是白鲸汽水（beluga.world）瓶身上的一个卡通白鲸形象：圆滚滚的蓝色身体，豆大的眼睛，永远挂着一种“事情不大”的微笑。如今，它已经游出了瓶身：旧码头灯会上的小鱼灯、海风广场的雕塑、孩子书包上的挂件，甚至市政公众号推文的结尾表情包。',
        '一条没有台词、不会卖萌、甚至有点胖的鱼，凭什么成为全城顶流？答案或许藏在它的姿态里。蓝色大肥鱼从不着急，不追热点，也不刻意讨好谁。它只是安静地浮在那里，像每个澄湾人周日下午三点的状态——松弛、笃定，带着一点“这样也挺好”的从容。',
        '在节奏越来越快的互联网上，我们习惯了被催促：要更快、要更强、要做成更大的结果。而蓝色大肥鱼提供的是另一种可能：慢一点也没关系，胖一点也没关系，不被所有人喜欢也没关系。年轻人把它做成表情包，配文“今天也要像大肥鱼一样活着”；加班的人在工位上摆一只它的玩偶，自嘲是“吗喽”里最圆的那一只。',
        '当然，也有人觉得它不过是一次成功的商业符号。但一个形象能真正走进一座城市的日常，光靠营销是不够的。它必须刚好接住人们的情绪——在澄湾，这种情绪是松弛，是善意，是不用时时刻刻证明自己。',
        '所以，当有人问起蓝色大肥鱼为什么这么受欢迎，或许可以这样回答：因为它让我们想起，生活本来可以不必那么用力。它不烧心，不内耗，只是认认真真地做一条快乐的鱼。这样的吉祥物，谁不想带回家呢？'
      ]
    },
    {
      id: 'safest-city',
      category: '要闻',
      tag: '城市荣誉',
      title: '澄湾获评“全国最让人放心的城市”，评审组：连扣分理由都没找到',
      summary: '在 2026 年度城市宜居与公共安全评估中，澄湾在治安、交通、食品安全与邻里互助四项指标上全部满分。评审组透露，实地暗访三天，唯一记录到的“异常”是有人把捡到的钱包追了两条街送还。',
      author: '陆行舟',
      authorRole: '本报记者',
      date: '2026-12-13',
      readTime: '4 分钟',
      tags: ['宜居城市', '公共安全', '要闻'],
      body: [
        '12 月 12 日，2026 年度全国城市宜居与公共安全评估结果公布，澄湾市以总分 98.6 分位列“最让人放心的城市”榜首，并在治安环境、交通安全、食品安全与邻里互助四项指标上全部拿到满分。这是澄湾连续第五年进入该榜单前三。',
        '“说实话，扣分理由我们找了很久。”评审组专家在电话采访中坦言，评估组在澄湾进行了为期三天的实地暗访，走访了青柠港、旧码头、栖鹭湾等六个片区，未发现一起交通违法、一处食品安全隐患。唯一被写进记录本的“异常事件”，是评审组成员在潮汐大道遗落了一个钱包，十分钟后被一位中学生追了两条街送还，“孩子把钱包递过来，说了句‘叔叔您拿好’，转身就跑了。”',
        '消息传开后，澄湾人的反应相当平静。在旧码头晨练的退休工人老郑说：“这有啥好稀奇的，本来就该这样。”也有人半开玩笑地担心，拿了第一会不会“树大招风”。对此，市政府新闻办回应：荣誉属于每一位认真生活的市民，澄湾不会因此改变节奏，“该几点开集市还几点开，该让行还让行。”',
        '傍晚，青柠港的海风照常吹起，集市收摊，摊主们把地面打扫干净才离开。对这座小城来说，奖牌会被收进陈列柜，而明天早上六点，面包依旧准时出炉。'
      ]
    },
    {
      id: 'cloudtop-view',
      category: '文体',
      tag: '地标重开',
      title: '云顶观景台重新开放：站在 328 米高处，看一座不会下雨的城',
      summary: '经过三个月的步道修缮，云顶观景台于昨日重新迎客。晴空之下，青柠港、白堤路、珊瑚湾与整片海面尽收眼底。首批登顶的市民说：“住了二十年，第一次从上面看自己的日子。”',
      author: '温以宁',
      authorRole: '本报记者',
      date: '2026-12-12',
      readTime: '4 分钟',
      tags: ['云顶观景台', '地标', '重新开放'],
      body: [
        '上午九点，云顶观景台入口处排起了不长不短的队。经过三个月的步道修缮与护栏加固，这座海拔 328 米的观景台在昨日重新开放。沿着新铺的木栈道向上走，两侧的山茶开得正好，海风穿过松林，把城市的喧嚣一点点留在身后。',
        '站上观景台的那一刻，整座澄湾铺展在脚下：青柠港的彩色屋顶像撒在岸边的糖豆，潮汐大道上的薄荷绿电车小得像玩具，白堤路的梧桐排成一条整齐的线，再远处，珊瑚湾的海水由浅青渐变成深蓝，一直延伸到天边。',
        '“住了二十年，第一次从上面看自己的日子。”市民吴阿姨举着手机拍个不停，她指着远处一片白色建筑说，那是她工作的图书馆，“从这个角度看，好像也没那么普通了。”几个放学的孩子在栏杆边数着经过的电车，每数到一辆就欢呼一声，成了观景台上最热闹的显眼包。',
        '观景台管理方提醒，重新开放后每日限流 1,200 人，建议市民错峰前往，日落前半小时是最佳观赏时段。至于为什么恰好是 328 米——“和晴天数一样，纯属巧合。”工作人员笑着说，“也可能不是巧合。”'
      ]
    }
  ];

  var HOT_IDS = ['sunny-328', 'harbor-lantern', 'beluga-rice-soda', 'library-late', 'tidemind-assistant'];
  var HOT_VIEWS = {
    'sunny-328': '8.6 万',
    'harbor-lantern': '6.2 万',
    'beluga-rice-soda': '5.8 万',
    'library-late': '4.9 万',
    'tidemind-assistant': '4.5 万'
  };

  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var BASE_TITLE = document.title;

  /* ------------------------------------------------------------------------
     2. 元素引用与状态
     ------------------------------------------------------------------------ */

  var homeView = document.getElementById('home-view');
  var articleView = document.getElementById('article-view');
  var grid = document.getElementById('news-grid');
  var gridCount = document.getElementById('grid-count');
  var emptyState = document.getElementById('empty-state');
  var hotList = document.getElementById('hot-list');
  var articleContent = document.getElementById('article-content');
  var articleCrumb = document.getElementById('article-crumb');
  var articlePager = document.getElementById('article-pager');
  var relatedSection = document.getElementById('related');
  var relatedGrid = document.getElementById('related-grid');
  var toastRegion = document.getElementById('toast-region');
  var subscribePanel = document.getElementById('subscribe-panel');

  var filterButtons = Array.prototype.slice.call(document.querySelectorAll('[data-filter]'));
  var activeFilter = '全部';
  var lastScrollY = 0;
  var currentArticleId = null;
  var toastTimer = null;
  var subscribeInitialHTML = subscribePanel ? subscribePanel.innerHTML : '';

  /* ------------------------------------------------------------------------
     3. 工具函数
     ------------------------------------------------------------------------ */

  function byId(id) {
    for (var i = 0; i < ARTICLES.length; i++) {
      if (ARTICLES[i].id === id) return ARTICLES[i];
    }
    return null;
  }

  function indexOfId(id) {
    for (var i = 0; i < ARTICLES.length; i++) {
      if (ARTICLES[i].id === id) return i;
    }
    return -1;
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function formatDate(iso, full) {
    var parts = String(iso).split('-');
    var y = parts[0];
    var m = parseInt(parts[1], 10);
    var d = parseInt(parts[2], 10);
    return full ? y + '年' + m + '月' + d + '日' : m + '月' + d + '日';
  }

  function motionOK() {
    return !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function showToast(message) {
    if (!toastRegion) return;
    if (toastTimer) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    toastRegion.innerHTML = '';
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    toastRegion.appendChild(el);
    toastTimer = window.setTimeout(function () {
      el.classList.add('is-leaving');
      window.setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 320);
    }, 3200);
  }

  /* ------------------------------------------------------------------------
     4. 首页渲染：新闻网格 + 热榜
     ------------------------------------------------------------------------ */

  function cardHTML(article, index) {
    var media;
    if (article.image) {
      media = '<div class="card-media"><img src="' + article.image + '" alt="' + escapeHTML(article.imageAlt || '') + '" loading="lazy"></div>';
    } else {
      media = '<div class="card-art" data-cat="' + article.category + '" aria-hidden="true"><span class="card-glyph">' + article.category.charAt(0) + '</span></div>';
    }
    return (
      '<article class="news-card" data-article="' + article.id + '" data-cat="' + article.category + '" style="--i:' + index + '">' +
        '<a class="card-hit" href="#article/' + article.id + '" aria-label="阅读全文：' + escapeHTML(article.title) + '"></a>' +
        media +
        '<div class="card-body">' +
          '<p class="card-kicker">' +
            '<span class="cat-tag" data-cat="' + article.category + '">' + article.category + '</span>' +
            '<span class="card-tag">' + article.tag + '</span>' +
          '</p>' +
          '<h3 class="card-title">' + article.title + '</h3>' +
          '<p class="card-summary">' + article.summary + '</p>' +
          '<p class="card-meta"><span>' + article.author + '</span><span>' + formatDate(article.date) + '</span><span>' + article.readTime + '</span></p>' +
        '</div>' +
      '</article>'
    );
  }

  function renderGrid() {
    if (!grid) return;
    var list = activeFilter === '全部'
      ? ARTICLES
      : ARTICLES.filter(function (item) { return item.category === activeFilter; });

    grid.innerHTML = list.map(cardHTML).join('');

    if (gridCount) {
      gridCount.textContent = activeFilter === '全部'
        ? '共 ' + list.length + ' 篇报道'
        : activeFilter + ' · 共 ' + list.length + ' 篇报道';
    }
    if (emptyState) emptyState.hidden = list.length > 0;
  }

  function renderHot() {
    if (!hotList) return;
    hotList.innerHTML = HOT_IDS.map(function (id, index) {
      var article = byId(id);
      if (!article) return '';
      var rank = index < 9 ? '0' + (index + 1) : String(index + 1);
      return (
        '<li>' +
          '<a class="hot-item" href="#article/' + article.id + '" data-article="' + article.id + '">' +
            '<span class="hot-rank" aria-hidden="true">' + rank + '</span>' +
            '<span class="hot-body">' +
              '<span class="hot-title">' + article.title + '</span>' +
              '<span class="hot-meta">' +
                '<span class="hot-cat">' + article.category + '</span>' +
                '<span class="hot-views">' + (HOT_VIEWS[article.id] || '') + '阅读</span>' +
              '</span>' +
            '</span>' +
          '</a>' +
        '</li>'
      );
    }).join('');
  }

  function setFilter(category, options) {
    var opts = options || {};
    if (!category) return;
    activeFilter = category;
    filterButtons.forEach(function (btn) {
      var on = btn.getAttribute('data-filter') === category;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    renderGrid();

    if (opts.scroll) {
      var section = document.getElementById('news-heading');
      if (section) {
        var top = section.getBoundingClientRect().top + window.scrollY - 72;
        window.scrollTo({ top: Math.max(top, 0), behavior: motionOK() ? 'smooth' : 'auto' });
      }
    }
  }

  /* ------------------------------------------------------------------------
     5. 文章详情视图
     ------------------------------------------------------------------------ */

  function renderArticle(article) {
    var idx = indexOfId(article.id);
    var prev = idx > 0 ? ARTICLES[idx - 1] : null;
    var next = idx >= 0 && idx < ARTICLES.length - 1 ? ARTICLES[idx + 1] : null;

    if (articleCrumb) {
      articleCrumb.innerHTML = '澄湾晨报<span class="sep">/</span>' + article.category + '<span class="sep">/</span>正文';
    }

    var figure = '';
    if (article.image) {
      figure =
        '<figure class="article-figure">' +
          '<img src="' + article.image + '" alt="' + escapeHTML(article.imageAlt || '') + '" width="' + (article.imageW || 1600) + '" height="' + (article.imageH || 799) + '">' +
          '<figcaption>' + (article.imageCaption || '') + '</figcaption>' +
        '</figure>';
    }

    var bodyHTML = article.body.map(function (paragraph) {
      return '<p>' + paragraph + '</p>';
    }).join('');

    var tagsHTML = article.tags.map(function (t) {
      return '<span>#' + t + '</span>';
    }).join('');

    if (articleContent) {
      articleContent.innerHTML =
        '<header class="article-head">' +
          '<p class="kicker"><span class="cat-tag" data-cat="' + article.category + '">' + article.category + '</span><span class="kicker-note">' + article.tag + '</span></p>' +
          '<h1 class="article-title" id="article-title" tabindex="-1">' + article.title + '</h1>' +
          '<p class="article-deck">' + article.summary + '</p>' +
          '<div class="article-byline">' +
            '<span class="byline-author">' + article.authorRole + ' ' + article.author + '</span>' +
            '<span>' + formatDate(article.date, true) + '</span>' +
            '<span>阅读约 ' + article.readTime + '</span>' +
            '<span class="byline-source">澄湾晨报 · ' + article.category + '版</span>' +
          '</div>' +
        '</header>' +
        figure +
        '<div class="article-body">' + bodyHTML + '</div>' +
        '<footer class="article-foot">' +
          '<p class="article-tags">相关标签' + tagsHTML + '</p>' +
          '<p class="article-note">本文为澄湾晨报原创报道，转载请注明出处。新闻热线：000-0328-0000。</p>' +
        '</footer>';
    }

    if (articlePager) {
      articlePager.innerHTML = pagerHTML(prev, 'prev') + pagerHTML(next, 'next');
    }

    if (relatedSection && relatedGrid) {
      var related = ARTICLES.filter(function (item) {
        return item.id !== article.id && item.category === article.category;
      });
      for (var i = 0; i < ARTICLES.length && related.length < 3; i++) {
        var candidate = ARTICLES[i];
        if (candidate.id === article.id) continue;
        if (related.indexOf(candidate) === -1) related.push(candidate);
      }
      related = related.slice(0, 3);
      relatedGrid.innerHTML = related.map(relatedHTML).join('');
      relatedSection.hidden = related.length === 0;
    }
  }

  function pagerHTML(article, direction) {
    var isNext = direction === 'next';
    var label = isNext ? '下一篇 →' : '← 上一篇';
    var cls = 'pager-link ' + (isNext ? 'is-next' : 'is-prev');
    if (!article) {
      return (
        '<span class="' + cls + ' is-empty">' +
          '<span class="pager-label">' + (isNext ? '下一篇' : '上一篇') + '</span>' +
          '<span class="pager-title">' + (isNext ? '已是今日最后一篇报道' : '已是今日第一篇报道') + '</span>' +
        '</span>'
      );
    }
    return (
      '<a class="' + cls + '" href="#article/' + article.id + '" data-article="' + article.id + '">' +
        '<span class="pager-label">' + label + '</span>' +
        '<span class="pager-title">' + article.title + '</span>' +
      '</a>'
    );
  }

  function relatedHTML(article) {
    return (
      '<article class="rel-card" data-article="' + article.id + '" data-cat="' + article.category + '">' +
        '<a class="card-hit" href="#article/' + article.id + '" aria-label="阅读：' + escapeHTML(article.title) + '"></a>' +
        '<p class="rel-kicker"><span class="cat-tag" data-cat="' + article.category + '">' + article.category + '</span><span>' + article.tag + '</span></p>' +
        '<h3 class="rel-title">' + article.title + '</h3>' +
        '<p class="rel-meta">' + article.author + ' · ' + formatDate(article.date) + ' · ' + article.readTime + '</p>' +
      '</article>'
    );
  }

  function parseArticleHash() {
    var match = /^#article\/([A-Za-z0-9_-]+)$/.exec(window.location.hash || '');
    return match ? match[1] : null;
  }

  function clearArticleHash() {
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (err) {
      if (window.location.hash) window.location.hash = '';
    }
  }

  function openArticle(id, options) {
    var opts = options || {};
    var article = byId(id);
    if (!article) return;
    if (!articleView || !homeView) return;
    if (!articleView.hidden && currentArticleId === id) return;

    if (articleView.hidden) lastScrollY = window.scrollY;
    currentArticleId = id;

    renderArticle(article);

    homeView.hidden = true;
    articleView.hidden = false;
    document.title = article.title + ' · 澄湾晨报';
    window.scrollTo(0, 0);

    var heading = document.getElementById('article-title');
    if (heading) heading.focus({ preventScroll: true });

    if (!opts.fromHistory) {
      var hash = '#article/' + id;
      try {
        window.history.pushState({ view: 'article', id: id }, '', hash);
      } catch (err) {
        window.location.hash = 'article/' + id;
      }
    }
  }

  function closeArticle(options) {
    var opts = options || {};
    if (!articleView || !homeView || articleView.hidden) return;

    articleView.hidden = true;
    homeView.hidden = false;
    currentArticleId = null;
    document.title = BASE_TITLE;

    var restoreY = lastScrollY || 0;
    window.requestAnimationFrame(function () {
      window.scrollTo(0, restoreY);
    });

    if (!opts.fromHistory) {
      if (window.history.state && window.history.state.view === 'article') {
        window.history.back();
      } else {
        clearArticleHash();
      }
    }
  }

  function syncFromLocation() {
    var id = parseArticleHash();
    if (id && byId(id)) {
      openArticle(id, { fromHistory: true });
    } else {
      closeArticle({ fromHistory: true });
    }
  }

  /* ------------------------------------------------------------------------
     6. 页面滚动定位（订阅按钮、页脚快捷入口）
     ------------------------------------------------------------------------ */

  function scrollToElement(el, offset) {
    if (!el) return;
    var top = el.getBoundingClientRect().top + window.scrollY - (offset || 0);
    window.scrollTo({ top: Math.max(top, 0), behavior: motionOK() ? 'smooth' : 'auto' });
  }

  function leaveArticleForSection() {
    if (articleView && !articleView.hidden) {
      closeArticle({ fromHistory: true });
      clearArticleHash();
    }
  }

  function goToSection(id) {
    leaveArticleForSection();
    var el = document.getElementById(id);
    if (!el) return;
    window.requestAnimationFrame(function () {
      scrollToElement(el, id === 'main-content' ? 0 : 66);
    });
  }

  function goToSubscribe() {
    leaveArticleForSection();
    var target = document.getElementById('subscribe');
    if (!target) return;
    var form = document.getElementById('subscribe-form');
    window.requestAnimationFrame(function () {
      scrollToElement(target, 62);
      if (!form) {
        showToast('您已经订阅过啦 · 明天 06:30，第 329 个晴天见');
        return;
      }
      window.setTimeout(function () {
        var input = document.getElementById('sub-email');
        if (input) input.focus({ preventScroll: true });
      }, motionOK() ? 520 : 80);
    });
  }

  /* ------------------------------------------------------------------------
     7. 订阅表单（纯前端校验，不联网）
     ------------------------------------------------------------------------ */

  function bindSubscribeForm() {
    if (!subscribePanel) return;
    var form = document.getElementById('subscribe-form');
    if (!form) return;

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var input = document.getElementById('sub-email');
      var msg = document.getElementById('sub-msg');
      if (!input || !msg) return;

      var value = (input.value || '').trim();

      if (!value) {
        input.setAttribute('aria-invalid', 'true');
        msg.textContent = '请先填写邮箱地址，澄湾的晴天需要一个收件人。';
        msg.classList.add('is-error');
        input.focus();
        return;
      }

      if (!EMAIL_RE.test(value)) {
        input.setAttribute('aria-invalid', 'true');
        msg.textContent = '这个邮箱好像少了一点什么（例如 name@example.com），再检查一下吧。';
        msg.classList.add('is-error');
        input.focus();
        return;
      }

      input.removeAttribute('aria-invalid');
      msg.textContent = '';
      msg.classList.remove('is-error');

      subscribePanel.innerHTML =
        '<div class="subscribe-success" role="status">' +
          '<span class="success-mark" aria-hidden="true">' +
            '<svg viewBox="0 0 24 24"><path d="M4 12.5l5 5L20 6.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
          '</span>' +
          '<h3>订阅成功</h3>' +
          '<p>明天 06:30，第 329 个晴天将准时送达 <span class="success-mail">' + escapeHTML(value) + '</span>。</p>' +
          '<p>订阅后，您将每天收到同样晴朗的澄湾。这里从不下雨，请放心把伞留在家里。</p>' +
          '<button class="btn btn-ghost-light" type="button" data-resubscribe>换个邮箱再订</button>' +
        '</div>';

      showToast('订阅成功 · 明天 06:30，第 329 个晴天见');
    });

    form.addEventListener('input', function (event) {
      var input = event.target;
      if (!input || input.id !== 'sub-email') return;
      if (input.getAttribute('aria-invalid') === 'true') {
        input.removeAttribute('aria-invalid');
        var msg = document.getElementById('sub-msg');
        if (msg) {
          msg.textContent = '';
          msg.classList.remove('is-error');
        }
      }
    });
  }

  function resetSubscribeForm() {
    if (!subscribePanel) return;
    subscribePanel.innerHTML = subscribeInitialHTML;
    bindSubscribeForm();
    var input = document.getElementById('sub-email');
    if (input) input.focus();
  }

  /* ------------------------------------------------------------------------
     8. 事件委托
     ------------------------------------------------------------------------ */

  function handleClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;

    // 外链拦截：统一交给宿主接管
    var hostLink = target.closest('a[data-host]');
    if (hostLink) {
      event.preventDefault();
      showToast('即将前往 ' + hostLink.getAttribute('data-host') + ' · 站外跳转已由宿主接管');
      return;
    }

    // 打开文章（按住修饰键或中键点击时保留浏览器默认的新标签页行为，深链同样可用）
    var articleTrigger = target.closest('[data-article]');
    if (articleTrigger) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      openArticle(articleTrigger.getAttribute('data-article'));
      return;
    }

    // 栏目筛选
    var filterBtn = target.closest('[data-filter]');
    if (filterBtn) {
      setFilter(filterBtn.getAttribute('data-filter'), { scroll: true });
      return;
    }

    // 订阅按钮（报头）
    if (target.closest('[data-subscribe]')) {
      goToSubscribe();
      return;
    }

    // 电子报预览
    if (target.closest('[data-epaper]')) {
      showToast('明日头版正在付印，今晚 23:59 准时送达（同样是晴天）');
      return;
    }

    // 返回列表
    if (target.closest('[data-back]')) {
      closeArticle();
      return;
    }

    // 重新订阅
    if (target.closest('[data-resubscribe]')) {
      resetSubscribeForm();
      return;
    }

    // 页脚快捷入口
    var gotoLink = target.closest('[data-goto]');
    if (gotoLink) {
      event.preventDefault();
      goToSection(gotoLink.getAttribute('data-goto'));
      return;
    }

    // 返回顶部
    if (target.closest('[data-back-to-top]')) {
      window.scrollTo({ top: 0, behavior: motionOK() ? 'smooth' : 'auto' });
    }
  }

  function handleKeydown(event) {
    if (event.key === 'Escape' && articleView && !articleView.hidden) {
      closeArticle();
    }
  }

  /* ------------------------------------------------------------------------
     9. 初始化
     ------------------------------------------------------------------------ */

  function init() {
    renderHot();
    renderGrid();
    bindSubscribeForm();

    document.addEventListener('click', handleClick);
    document.addEventListener('keydown', handleKeydown);
    window.addEventListener('popstate', syncFromLocation);
    window.addEventListener('hashchange', syncFromLocation);

    syncFromLocation();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
