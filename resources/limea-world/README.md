# 澄湾市 · 虚拟互联网世界

> 一座常年晴朗、一切刚刚好的海滨小城。这里的每一个网站，都希望你看到它最想让你看到的样子。

这是给游戏世界准备的「楚门式」虚拟互联网：一座虚构的海滨小城 **澄湾市**（Chengwan），常年晴 24°C，连续第 328 个晴天。城里有交通、报纸、汽水、AI 公司、灯塔、渔市、书店、电影院、论坛，甚至还有几个从海外飘过来的英文科技站。

所有网站都是**纯静态 HTML + CSS + 原生 JS**：零依赖、零构建、无外部请求，双击 `index.html` 或塞进 iframe / WebView 就能跑。

当前收录：**44 个网站**、**44 个透明底 SVG logo**、**58 张位图**（其中 7 个站点由 Gemini 客串编写，多为英文科技/媒体站，表里用 ✦ 标出）。

---

## 怎么逛

- 直接双击任意 `sites/<站点 id>/index.html` 就能打开。
- 也可以跑一个本地静态服务器，从 `sites/` 目录访问。
- 站点之间页脚的友链都带 `data-host="xxx.world"`，点击**不会真的跳转**，而是被拦截并弹出“已拦截前往 xxx 的传送门”，同时派发事件——接入游戏时监听事件就能做真正的站间跳转（见下方「接入约定」）。
- 总索引在 [`index.json`](index.json)，包含世界观信息、所有站点元数据和 logo 清单，路径全部相对本目录。

---

## 网站目录

[AI 娘同好会](sites/ai-niang/index.html)（`ai-niang.world`）收录社区同人角色档案、设定稿和插画。

### 消费品牌

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 白鲸汽水 | `beluga.world` | 每一口，都刚刚好。 | 5 种口味切换整页变色 + CSS 手绘汽水罐、汽水实验室摇一摇、限定“白饭海盐”联名、线下点位筛选 |

### 新闻媒体

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 澄湾晨报 | `morningpost.world` | 今天澄湾，依旧晴朗。 | 报纸式排版、10 篇完整文章、栏目筛选与文章详情、热榜 / 天气 / 订阅 |
| ✦ Patchnote | `patchnote.world` | Engineering news, benchmarks & open-source releases. | 英文开发者资讯站：点赞、主题筛选、搜索、文章抽屉、评论、暗色模式、投稿 |

### 科技公司

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 汐灵智能 | `tidemind.world` | 让每一天，刚刚好。 | 汐灵 AI 娘聊天演示（本地脚本回复）、价格月/年切换、开发者终端复制代码、岗位展开 |
| ✦ Orbital Grid | `orbitalgrid.world` | Compute that orbits closer to your users. | 边缘计算 / GPU 云平台：全球区域地图、部署终端模拟、代码 tab、集群价格计算、30 天遥测 |
| ✦ Kestrel Systems | `kestrel.world` | Tools you can unscrew, repair, and outlive. | 工业硬件与开放声学实验室：硬件目录切换、Web Audio 合成器示波器、固件发布筛选、Batch 04 预约票 |
| ✦ Helios | `heliosdb.world` | Build in a weekend. Scale to millions. | Serverless Postgres 风格：SQL Studio、模拟 WebSocket WAL 流、数据库分支切换 |
| ✦ Arc Foundry | `arcfoundry.world` | Intelligence built to be understood, not merely scaled. | 编辑型 AI 研究实验室：技术报告筛选、BibTeX 阅读弹窗、Arc-4 定价表、安全评估指标 |
| ✦ Codeharbor | `codeharbor.world` | Open-source hosting for the .world ecosystem. | 代码托管站（`tidemind/harbor-runtime`）：文件浏览器、源码查看、Star 持久化、Issues / PRs / Releases、贡献热力图 |

### 旅游景点

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 澄湾灯塔景区 | `lighthouse.world` | 第 328 个晴天，灯塔照常亮起。 | 复古航海明信片风；景点三卡、潮汐时刻表今明切换、观景预约 |
| 灯塔民宿 | `lighthouseinn.world` | 推窗是海，关灯是浪。 | 三种房型切换、散步路线 SVG 地图、按晚数试算预订 |
| 澄湾海洋馆 | `oceanmuseum.world` | 把整片海，搬进玻璃里。 | 白鲸白白 / 鲸鲨 / 水母三大展区切换、表演时间表、门票 |
| 澄湾动物园 | `zoo.world` | 动物不营业，它们只是刚好住在这里。 | SVG 园区地图 5 个可点热点、明星动物卡、门票信息 |

### 餐饮美食

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 旧码头渔市 | `fishmarket.world` | 凌晨四点的海，五点就在你碗里。 | 今日渔获分类筛选（鱼 / 虾蟹 / 贝类 / 海藻）、摊主介绍、拍卖时间 |
| 青柠咖啡 | `limecoffee.world` | 慢一点，咖啡不会跑。 | 日系咖啡馆；3 支手冲豆单切换、常驻菜单、门店信息 |
| 慢慢面包房 | `slowbakery.world` | 面团醒得慢，日子过得软。 | 今日出炉时刻表高亮下一炉、6 款面包图鉴点选看价格口感 |
| 夜猫子小酒馆 | `nightowl.world` | 天亮之前，都算昨晚。 | 暗紫霓虹；酒单分类切换、驻唱排期、摇两颗骰子的小游戏 |

### 生活服务

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 澄湾气象台 | `weather.world` | 明日晴，未来很多日也晴。 | 极简气象仪表盘；七日预报联动详情、空气质量、328 天晴天计数 |
| 鲸鱼宠物店 | `pet.world` | 领养代替购买，陪伴不用加钱。 | 5 只待领养小动物卡片弹详情、洗护价目、门店信息 |
| 星光照相馆 | `starphoto.world` | 把今天，洗成一张不会褪色的照片。 | 拍立得样片墙切换原片 / 胶片 / 黑白滤镜、套餐价目、预约表单 |
| 澄湾人才网 | `job.world` | 在澄湾，找一份不烧心的工作。 | 关键词 + 类别实时筛选、5 个虚构职位投递、热招公司 |
| 闲置小岛 | `secondhand.world` | 你的闲置，是别人的刚好。 | 跳蚤市场拼贴风；分类筛选、商品点赞、发布闲置本地新增卡片 |
| 澄湾市第一医院 | `hospital.world` | 愿你只在门口的海风里路过。 | 6 个科室导航、预约挂号生成预约码、门急诊时间 |
| 澄湾邮政 | `post.world` | 有些话，值得慢慢送到。 | 写虚拟明信片实时预览、切换 3 种邮票、网点与邮编查询 |
| 野花与鲸花店 | `wildflower.world` | 把一小片晴天包起来送人。 | 水彩柔粉；4 束花点选看花语 / 价格、配送说明、订花 |
| ✦ 海猫便利店 | `seagullmart.world` | 每个路口，都有一盏不关的灯。 | 24 小时便利店：昼夜模式、本周新品、关东煮自选、饭团人气榜、海猫积分扭蛋、门店查找、夜班日记 |

### 运动健康

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 潮汐健身 | `tidegym.world` | 今天流的汗，是明天抬得起的杠。 | 黑橙力量感；课程表筛选、教练卡、BMI 计算器、会员价格 |
| 潮汐冲浪俱乐部 | `tidesurf.world` | 浪来了就站起来，没来就再等一会儿。 | 今明浪况切换、课程列表、教练团队 |

### 文化场馆

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 澄湾市图书馆 | `library.world` | 安静一点，故事会自己走过来。 | 索引卡纸张风；馆藏即时检索、借阅规则、本周活动 |
| 潮汐书店 | `tidebooks.world` | 潮水退去，书页留下来。 | 墨绿编辑风；纯 CSS 手绘书封、本周书单、店员便签推荐、周末活动 |
| 蓝鲸剧场 | `bluewhale.world` | 幕布拉开之前，先深呼吸。 | 剧场红幕 + 金；竖版海报、3 部剧目切换、按区域购票 |

### 休闲娱乐

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 澄湾电影院 | `cinema.world` | 灯一关，另一个澄湾就亮了。 | 黑金胶片；3 部热映影片切换、SVG 选座与总价计算、卖品小卡 |
| 像素游戏厅 | `arcade.world` | 投一枚币，回到没有烦恼的下午。 | CRT 像素风；可玩的 Canvas 小游戏「接住青柠」（30 秒）、高分榜、机台介绍 |
| 潮汐FM | `radio328.world` | 把海风调到合适的音量。 | 复古收音机：播放 / 暂停、3 个频道切换、波形跳动、节目表、点歌留言 |
| 澄湾电视台 | `cwtv.world` | 澄湾的一天，从早间新闻到晚间剧场。 | CRT 测试卡；3 个频道 CSS 场景动画、今日节目单、台前幕后 |

### 教育校园

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 澄湾大学 | `cwu.world` | 海边有一所不太着急的大学。 | 学院蓝；4 个院系切换、校园新闻、招生问答手风琴 |
| 潮汐码农学院 | `tidecode.world` | 先跑通，再优雅。 | 终端黑绿；3 条学习路线 tab、代码示例一键复制、报名、常见疑问 |

### 金融房产

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 潮汐银行 | `tidebank.world` | 像潮水一样，稳稳地涨。 | 深蓝 + 金；存贷款利率表、利息计算器、网点列表 |
| 老街租房 | `oldtownrent.world` | 在老街，租一段有骑楼的日子。 | 暖棕手绘感；租金 / 户型筛选、3 套房源展开详情、预约看房 |

### 交通出行

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 潮汐交通 | `tide.world` | 把每一段路，都安排得刚刚好。 | SVG 线路图（4 条线切换 + 站点详情）、票价计算器、公告折叠、站务员小汐 |
| 青柠单车 | `limebike.world` | 扫一下，海风就出发。 | SVG 站点地图、扫码开锁进度动画、骑行计时计费与行程结算 |
| 深海快递 | `deepsea-express.world` | 再远的海岛，也给你送到。 | 运单查询（试试 `DS3282026`）4 步轨迹、运费估算、服务介绍 |

### 社区论坛

| 站点 | 域名 | 一句话 | 有什么好玩的 |
| --- | --- | --- | --- |
| 楚门论坛 | `truman.world` | 你有没有觉得，今天的天气有点太准时了？ | 暗色 BBS；5 帖列表 / 楼层 / 点赞、发帖模拟——提到“楚门 / 出口 / 摄像 / 天空”等词会触发导播间的隐藏回复 |

---

## 目录结构

```text
resources/limea-world/
├─ index.json              # 总索引：世界观、站点列表、logo 列表
├─ README.md               # 你正在看的这份说明
├─ sites/
│  └─ <站点 id>/
│     ├─ index.html        # 页面结构与文案
│     ├─ styles.css        # 样式、响应式、减少动态适配
│     ├─ app.js            # 交互逻辑与跨站链接拦截
│     ├─ logo.svg          # 透明底 logo，viewBox="0 0 64 64"
│     └─ images/           # 部分站点有插画（1600×900，竖版 900×1600）
├─ generated/              # 角色插画彩蛋：DeepSeek 娘两张
└─ tools/
   ├─ generate-images.mjs  # Seedream 5.5 生图脚本（支持 --ref 参考图）
   └─ prompts/             # 生图提示词留档
```

每个站点都是自包含的：没有共享 CSS / JS，也没有 npm 依赖，拷走一个文件夹就能独立运行。

---

## index.json 字段说明

- `world`：世界设定，包括 `id`、`name`、`englishName`、`domain`、`description`、`weather`（天气 / 温度 / 风 / 连续晴天数）、`updatedAt`。
- `sites[]`：每个站点一条，常用字段：
  - `id` / `name` / `englishName` / `host`：站点标识、中英文名、游戏内域名；
  - `category` / `tagline` / `description` / `tags`：分类、标语、简介、标签，可用于游戏内“搜索 / 分类 / 收藏”；
  - `mascot`：吉祥物或角色名（没有则为 `null`）；
  - `themeColor` / `accentColor`：主题色与辅助色；
  - `folder` / `entry` / `logo` / `images`：相对本目录的路径；
  - `tech`：固定为 `html-css-js`。
- `logos[]`：每个站点一条，包含 `id`、`siteId`、`name`、`svg`、`themeColor`、`transparent: true`、`viewBox: "0 0 64 64"`，方便游戏内统一渲染 favicon / 桌面图标 / 书签栏。

---

## 接入约定

- **跨站跳转**：页脚友链使用 `<a href="#" data-host="xxx.world">`。站点 `app.js` 会拦截点击并：
  1. 派发 `document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host, label } }))`；
  2. 若在 iframe 中，同时向父窗口发送 `window.parent.postMessage({ type: 'limea-world:navigate', host }, '*')`；
  3. 弹出“已拦截前往 xxx 的传送门”的轻提示，不发生真实跳转。
- 游戏里可以监听上述事件，用 `index.json` 的 `host ↔ entry` 映射加载对应页面，或用 `iframe` 直接嵌入 `entry`。
- 所有站点不发起任何外部网络请求，也不依赖外部字体或 CDN，离线环境可用。
- 站点已适配桌面与移动宽度，并支持 `prefers-reduced-motion`。

---

## 新增一个站点

1. 在 `sites/` 下新建文件夹（建议用英文 kebab-case 的 `id`），放入 `index.html`、`styles.css`、`app.js`、`logo.svg`，有插画就放 `images/`。
2. 在 `index.json` 的 `sites` 和 `logos` 里各加一条，路径相对 `resources/limea-world/`。
3. 页脚加 2–3 个其他站点的 `data-host` 友链，并复用上面的跨站拦截逻辑。
4. 需要插画时可以用 `tools/generate-images.mjs` 调用火山引擎 Seedream 5.5（key 通过环境变量 `ARK_API_KEY` 传入，不要写进文件），生成后压到 1600×900（竖版 900×1600）：

```powershell
$env:ARK_API_KEY = "你的 key"
node tools/generate-images.mjs --prompt-file prompt.txt --out sites/demo/images/hero.jpg --size 2048x1152
```

也可以加 `--ref 参考图.jpg` 传入角色参考图，或加 `--prompt "提示词"` 直接写提示词。

---

## 世界彩蛋

- **328 个晴天**：贯穿所有站点的共同梗，气象台、灯塔景区、邮政邮票里都能找到。
- **蓝色大肥鱼爱吃白米饭**：来自 `generated/` 里的 DeepSeek 娘插画，也是汐灵智能“小汐”的朋友。
- **站间互链**：每个站页脚都有 2–3 个友链，顺着 `data-host` 能把整座澄湾市串起来。
- **楚门味**：楚门论坛的隐藏回复、澄湾电视台的测试卡、澄湾晨报里“一切都刚刚好”的新闻，都在提醒你——这里的每一天，都有人希望你看到它最想让你看到的样子。

---

## 说明

- 所有品牌、人物、域名、新闻、备案号均为虚构，仅用于游戏世界内的氛围展示。
- 站点内容与 `index.json` 一一对应；如果改了站点名称、域名或图片，记得同步更新索引。
