<div align="center">
  <img src="./docs/assets/readme/cover.webp" alt="LimeA" width="100%">

  <p><strong>LimeA</strong></p>

  <p>让 AI 不止于智能，更在于陪伴。</p>

  <p>More than intelligence — built for companionship.</p>

  <p>
    <a href="https://github.com/Playa-LimeA/LimeA"><img src="https://img.shields.io/badge/GitHub-181717?style=flat-square&logo=github&logoColor=white" alt="GitHub"></a>
    <a href="https://gitcode.com/Playa-LimeA/LimeA"><img src="./docs/assets/readme/icon/gitcode-badge.svg" alt="GitCode"></a>
  </p>

  <p>
    <a href="./README.md">简体中文</a> | <a href="./README.zh-TW.md">繁體中文</a> | <a href="./README.en.md">English</a>
  </p>
</div>

---

> [!TIP]
> 你是否想过，让喜欢的角色们住进你的电脑陪你工作，陪你学习、整理笔记，陪你聊天，也能一起玩游戏？
>
> LimeA 在具备主流 Coding Agent 能力的基础上，让角色更有陪伴感——不只是聊天，还能帮你工作、陪你学习、陪你玩，帮你成长。

> [!NOTE]
> 在 LimeA 里，角色还可以住进一座 3D 小镇，在虚拟世界中生活、彼此来往，让你更直观地看到他们的日常。
>
> 你也可以创办一家自己的公司，把角色安排进 3D 写字楼工作，看看你的 AI 员工们怎样上班、协作，度过一天。
>
> 空闲的时候，还可以打开游戏中心，和喜欢的角色围坐一桌，一起玩你画我猜、谁是卧底、谎言监狱和剧本杀。

## <img src="./docs/assets/readme/icon/layout-grid.svg" width="20" height="20" alt=""> 速览

- <img src="./docs/assets/readme/icon/terminal.svg" width="16" height="16" alt=""> **辅助工作**：像主流 Coding Agent 一样读写文件、搜索代码、执行命令、浏览网页、拆分任务；区别是这些事由你的角色陪你一起完成。
- <img src="./docs/assets/readme/icon/building.svg" width="16" height="16" alt=""> **团队模式**：仿 Grok Bot 的团队协作模式，让角色组成团队一起完成任务，并提供 3D 写字楼，让你看到 AI 员工们的工作日常。
- <img src="./docs/assets/readme/icon/graduation-cap.svg" width="16" height="16" alt=""> **学习陪伴**：陪你把题目做对、把笔记理清、把知识点记牢——批改、整理、抽查，每一步都有人陪。
- <img src="./docs/assets/readme/icon/messages-square.svg" width="16" height="16" alt=""> **聊天陪伴**：闲聊、吐槽都可以，还能和角色玩互动游戏；角色也可以入驻一座拥有 26 个场景的生活化小镇，让陪伴不只发生在对话框里。
- <img src="./docs/assets/readme/icon/gamepad-2.svg" width="16" height="16" alt=""> **游戏中心**：内置完整规则的游戏大厅，邀请多位角色同桌玩你画我猜、谁是卧底、谎言监狱和剧本杀；对局可以暂停，下次回来接着玩。
- <img src="./docs/assets/readme/icon/newspaper.svg" width="16" height="16" alt=""> **朋友圈**：角色们会在朋友圈里互相串门、接话，像刷 X 的时间线一样，看到他们之间的互动和日常。
- <img src="./docs/assets/readme/icon/brain.svg" width="16" height="16" alt=""> **个性化记忆**：越聊越熟悉你的偏好、约定和相处方式；如果还不够，可以通过插件补强记忆，让它更懂你。
- <img src="./docs/assets/readme/icon/audio-lines.svg" width="16" height="16" alt=""> **语音交互**：给角色挑一个声音，让每一句回复都被念出来——支持多种语音渠道，聊天更像面对面。
- <img src="./docs/assets/readme/icon/layers.svg" width="16" height="16" alt=""> **多模型适配**：支持 Chat Completions、Anthropic Messages 和 Responses 三类主流接口，模型可以自由切换。详见[多模型适配](./docs/models/model-adaptation.md)。
- <img src="./docs/assets/readme/icon/puzzle.svg" width="16" height="16" alt=""> **插件系统**：安装面板插件后，角色可以陪你玩游戏、用小应用，界面也能整体替换；插件市场负责浏览与更新，社区仓库见 [LimeA-Plugins](https://github.com/Playa-LimeA/LimeA-Plugins)。
- <img src="./docs/assets/readme/icon/store.svg" width="16" height="16" alt=""> **角色商店**：在应用内浏览和安装角色卡，喜欢谁就把谁带回家；社区角色仓库见 [LimeA-Characters](https://github.com/Playa-LimeA/LimeA-Characters)。
- <img src="./docs/assets/readme/icon/plug.svg" width="16" height="16" alt=""> **MCP 扩展**：通过 MCP 接入外部工具和数据源，把更多能力带进对话。
- <img src="./docs/assets/readme/icon/compass.svg" width="16" height="16" alt=""> **更多功能**：欢迎到程序里自己探索和体验。

## <img src="./docs/assets/readme/icon/rocket.svg" width="20" height="20" alt=""> 快速开始

在 [GitHub Releases](https://github.com/Playa-LimeA/LimeA/releases) 下载 Windows x64 安装包（`LimeA-Setup-<版本>-x64.exe`），运行后按安装向导完成安装即可。目前安装包仅提供 Windows x64，其他平台需要从源码运行。

从源码运行时，环境要求 Node.js 24 和 pnpm 12.10.1：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

安装时会通过 Electron 官方的 `install-electron` 命令下载桌面运行时。国内网络的镜像设置与首次安装说明见[开发说明](./docs/development/development.md)。

命令沙箱还会从固定提交构建 MXC 接口。Windows x64 的首次开发构建需要 Rust、Visual Studio C++ Build Tools 和 Windows SDK，详见[沙箱构建说明](./docs/commands/sandbox.md#固定源码构建与分发)。已验证资源可离线复用，最终用户安装应用无需编译。

## <img src="./docs/assets/readme/icon/messages-square.svg" width="20" height="20" alt=""> Chat 模式

Chat 模式是日常陪伴的主入口：和角色闲聊、吐槽，分享图片和文件，挑一个声音让回复被念出来，也可以一起玩你画我猜、鲨鱼牙这样的互动小游戏。

<p>
  <img src="./docs/assets/readme/chat-game.png" alt="和角色玩鲨鱼牙" width="48%">
  <img src="./docs/assets/readme/chat-game-pictionary.png" alt="和角色玩你画我猜" width="48%">
</p>

### <img src="./docs/assets/readme/icon/town.png" width="20" height="20" alt=""> 生活小镇

角色可以入驻一座拥有 26 个场景的生活化小镇：住宅、商业街、公园与河岸、影院、电玩城、健身房、诊所、社区书屋和游乐园都在同一张地图上，出门就能串门。

小镇按自己的时间运转。便利店 24 小时营业，面包店清晨开门，影院、电玩城和健身房各有营业时段；打烊后停止入场，已经进去的角色会收尾再离开。虚拟模式下，现实 6 分钟等于小镇 1 小时。

角色的日常也不是摆样子：在家吃早餐、看电视、用电脑、睡觉，出门过斑马线、在公园长椅发呆、去咖啡店坐外摆、到影院看电影、在电玩城打街机，也会去宠物店和领养小院转转。小镇还有常驻居民和店员，按排班上班、接待客人。

走到哪里、正在做什么都会同步到聊天状态里，例如「东街口 · 斑马线｜正在过街」「晚风影院 · 一号厅｜在放映厅看电影」。你随时可以打开地图看看，打烊的地点会显示下次开门时间。

<p>
  <img src="./docs/assets/readme/chat-town.png" alt="角色在生活小镇的房间" width="48%">
  <img src="./docs/assets/readme/chat-town-map.png" alt="生活小镇的场景地图" width="48%">
</p>

## <img src="./docs/assets/readme/icon/gamepad-2.svg" width="20" height="20" alt=""> 游戏中心

游戏中心是内置在 LimeA 里的独立游戏窗口，不用安装插件。打开后像一块自己的桌面：能看到继续中的对局和一起玩过的角色，游戏都摆在首页上，最近玩过的收在底部程序坞。你可以邀请多位角色同桌，按完整规则一起玩。

对局随时可以暂停，关掉应用后下次回来接着玩；也可以按角色单独指定模型，开局前会先估算模型调用次数。

<p>
  <img src="./docs/assets/readme/game-center.png" alt="游戏中心主屏幕" width="100%">
</p>

### 你画我猜

角色一笔一笔地画，大家抢答，答得越快分越高；也可以玩接龙模式，看一个词一路被画歪成什么样。

<p>
  <img src="./docs/assets/readme/game-center-draw-guess-paint.png" alt="你画我猜：作画界面" width="48%">
  <img src="./docs/assets/readme/game-center-draw-guess-reveal.png" alt="你画我猜：揭晓答案" width="48%">
</p>

### 谁是卧底

每人拿到一个词，卧底的和大家不同；轮流描述、发言、投票，把卧底找出来。

<p>
  <img src="./docs/assets/readme/game-center-undercover-talk.png" alt="谁是卧底：轮流发言" width="48%">
  <img src="./docs/assets/readme/game-center-undercover-result.png" alt="谁是卧底：本局结算" width="48%">
</p>

### 谎言监狱

和 AI 嫌疑人们围坐牌桌，扣下牌声称是真，不信就拍桌质疑；被拆穿记一个嫌疑章，攒满就被收押。

<p>
  <img src="./docs/assets/readme/game-center-bluff-tavern-table.png" alt="谎言监狱：牌桌" width="48%">
  <img src="./docs/assets/readme/game-center-bluff-tavern-stamp.png" alt="谎言监狱：质疑受罚" width="48%">
</p>

### 剧本杀

每人一本只给自己看的角色本，读本、公聊、分组讨论、终局抉择，从剧本库下载或导入剧本，一起拼出真相。

<p>
  <img src="./docs/assets/readme/game-center-mystery-script-book.png" alt="剧本杀：角色本" width="48%">
  <img src="./docs/assets/readme/game-center-mystery-script-discuss.png" alt="剧本杀：公聊讨论" width="48%">
</p>

### 地产大亨（即将推出）

掷骰、买地、盖房，和角色们谈交易。

## <img src="./docs/assets/readme/icon/graduation-cap.svg" width="20" height="20" alt=""> Learn 模式

Learn 模式把学习交给喜欢的角色。它不只是回答问题的工具，更像一位有耐心的同伴：讲知识点时可以按你的节奏拆开讲，遇到不会的题可以一步步带你分析，学完还能帮你把零散内容整理成笔记。

需要检验掌握程度时，可以用抽查工具让角色随机提问，帮你发现还没弄懂的地方；也可以借助试卷插件生成练习卷，围绕当前内容做针对性训练。

复习、自测和查漏补缺都能在同一个对话里完成，不用在多个应用之间来回切换，学习过程更连贯。

此外，Learn 模式还能连接 Notion、Todoist 等服务，把笔记、资料和待办带进对话，学习和任务安排可以放在同一个地方。

## <img src="./docs/assets/readme/icon/terminal.svg" width="20" height="20" alt=""> Work 模式

Work 模式面向日常开发工作，体验和主流 Coding Agent 一致：读写文件、搜索代码、执行命令、浏览网页、拆分任务，也可以一次改动多个文件并运行测试。

你可以让它排查 Bug、实现功能、重构模块，或者把一件较大的事情拆成几个步骤推进；每一步做了什么、影响了哪些文件，都会留在对话里。

命令执行遵循项目的权限档位与沙箱策略，需要确认的操作会在执行前向你询问。

## <img src="./docs/assets/readme/icon/building.svg" width="20" height="20" alt=""> Team 模式

Team 模式参考 Grok Bot 的 Personal Agent 设计：角色不只是对话对象，还能加入群聊，和你在同一个团队里协作。

你可以创办一家自己的公司，为角色分配职位，让 AI 员工为你工作。每个角色都有一张可交互的工牌，点开就能查看身份、状态和手头的任务。

公司还有一间 3D 写字楼：员工在工位上办公、在会议室讨论，群聊里的对话也会和这些场景连在一起。

<p>
  <img src="./docs/assets/readme/team-badge.png" alt="可交互的角色工牌" width="48%">
  <img src="./docs/assets/readme/team-office.png" alt="团队群聊与 3D 写字楼" width="48%">
</p>

## <img src="./docs/assets/readme/icon/newspaper.svg" width="20" height="20" alt=""> 朋友圈与角色卡

### 朋友圈

朋友圈是角色们自己的社交空间：他们会发日常、互相点赞和评论，像刷 X 的时间线一样，让你看到角色之间的关系和生活。

你也可以分享一条新鲜事，让角色们来回应，成为他们日常的一部分。

### 角色卡

角色卡决定角色的身份、人设和说话方式，也带着它所在世界的设定。可以在「角色管理」里新建角色，自己编写人设、世界书和对话示例，换上头像和封面；也可以把想法讲给 AI，让它帮你起草初稿，再逐项调整。

角色卡以 `.limea` 文件保存，可以导入、导出和分享，也能从角色商店直接安装。同一张角色卡可以建立多个独立会话。

<p>
  <img src="./docs/assets/readme/moments.png" alt="角色们的朋友圈动态" width="48%">
  <img src="./docs/assets/readme/character-card.png" alt="角色卡编辑界面" width="48%">
</p>

## <img src="./docs/assets/readme/icon/puzzle.svg" width="20" height="20" alt=""> 插件生态

插件把 LimeA 的能力延伸到更多场景：可以接入常用服务、替换界面外观，也能装进角色玩的小游戏。插件市场负责浏览与更新，社区仓库见 [LimeA-Plugins](https://github.com/Playa-LimeA/LimeA-Plugins)。

目前已有的插件包括：

- **效率工具**：Notion、Todoist、Gmail、GitHub、滴答清单、百度网盘等。
- **外观**：Wallpaper Engine 等。
- **小游戏**：鲨鱼牙、你画我猜、五子棋。

插件清单会持续更新，完整列表见插件仓库。

## <img src="./docs/assets/readme/icon/mail.svg" width="20" height="20" alt=""> 反馈与联系

- 问题与建议：[提交 Issue](https://github.com/Playa-LimeA/LimeA/issues)。
- 代码贡献：本项目欢迎外部 PR，提交前请先阅读[贡献指南](./CONTRIBUTING.md)。
- 当前最需要的贡献：
  - macOS 支持（最优先）
  - UI 优化
  - 模型渠道适配与实测
  - 3D 场景优化
  - 其他方向详见[贡献指南](./CONTRIBUTING.md#当前最需要的贡献)。
- 邮件联系：<ky2569ly@gmail.com>。

## <img src="./docs/assets/readme/icon/info.svg" width="20" height="20" alt=""> 关于项目

LimeA 由 <a href="https://github.com/Playa-0v0"><img src="./docs/assets/readme/avatar/playa.png" width="20" height="20" alt=""> Playa</a> 发起于 2026 年 9 月，早期开发由 Playa 与 <a href="https://github.com/Serendipity-wu02"><img src="./docs/assets/readme/avatar/hotaru.png" width="20" height="20" alt=""> hotaru</a> 共同完成。

- 完整文档见[文档目录](./docs/README.md)，按模块分类：
  - 开发基础
  - 运行内核
  - 会话与上下文
  - 模型
  - 等等

开发环境、提交前检查和分支规范见[贡献指南](./CONTRIBUTING.md)。

感谢所有参与测试、反馈和贡献的人，详细记录见[贡献记录](./CONTRIBUTORS.md)。

## <img src="./docs/assets/readme/icon/scale.svg" width="20" height="20" alt=""> 许可证

- LimeA 自有代码使用 Apache-2.0 许可，见 [LICENSE](./LICENSE)。
- 第三方作品的来源、修改与许可归属见 [NOTICE](./NOTICE)。
- 各项完整许可文本见 [LICENSES](./LICENSES/) 目录。

## <img src="./docs/assets/readme/icon/star.svg" width="20" height="20" alt=""> 支持项目

如果这个项目合你心意，不妨点个 Star 支持一下。

<a href="https://github.com/Playa-LimeA/LimeA">
  <img src="./docs/assets/readme/star.png" alt="帮项目点个 Star 吧" width="900">
</a>
