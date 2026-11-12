<div align="center">
  <h1><img src="./docs/assets/readme/logo.png" width="56" height="56" align="middle" alt=""> LimeA</h1>
</div>

<p align="center">
  <a href="https://github.com/Playa-LimeA/LimeA"><img src="https://img.shields.io/badge/GitHub-181717?style=flat-square&logo=github&logoColor=white" alt="GitHub"></a>
  <a href="https://gitcode.com/Playa-LimeA/LimeA"><img src="./docs/assets/readme/icon/gitcode-badge.svg" alt="GitCode"></a>
</p>

你是否想过，让喜欢的角色们住进你的电脑陪你工作，陪你学习、整理笔记，陪你聊天，也能一起玩游戏？

LimeA 在具备主流 Coding Agent 能力的基础上，让角色更有陪伴感——不只是聊天，还能帮你工作、陪你学习、陪你玩，帮你成长。

## <img src="./docs/assets/readme/icon/layout-grid.svg" width="20" height="20" alt=""> 速览

- <img src="./docs/assets/readme/icon/terminal.svg" width="16" height="16" alt=""> **辅助工作**：像主流 Coding Agent 一样读写文件、搜索代码、执行命令、浏览网页、拆分任务；区别是这些事由你的角色陪你一起完成。
- <img src="./docs/assets/readme/icon/graduation-cap.svg" width="16" height="16" alt=""> **学习陪伴**：陪你把题目做对、把笔记理清、把知识点记牢——批改、整理、抽查，每一步都有人陪。
- <img src="./docs/assets/readme/icon/messages-square.svg" width="16" height="16" alt=""> **聊天陪伴**：闲聊、吐槽、玩游戏都可以；插件生态还能把更多生活场景接进来，让陪伴不只发生在对话框里。
- <img src="./docs/assets/readme/icon/brain.svg" width="16" height="16" alt=""> **个性化记忆**：越聊越熟悉你的偏好、约定和相处方式；如果还不够，可以通过插件补强记忆，让它更懂你。
- <img src="./docs/assets/readme/icon/audio-lines.svg" width="16" height="16" alt=""> **语音交互**：给角色挑一个声音，让每一句回复都被念出来——支持多种语音渠道，聊天更像面对面。
- <img src="./docs/assets/readme/icon/layers.svg" width="16" height="16" alt=""> **多模型适配**：支持 Chat Completions、Anthropic Messages 和 Responses 三类主流接口，模型可以自由切换。详见[多模型适配](./docs/models/model-adaptation.md)。
- <img src="./docs/assets/readme/icon/puzzle.svg" width="16" height="16" alt=""> **插件系统**：安装面板插件后，角色可以陪你玩游戏、用小应用，界面也能整体替换；插件市场负责浏览与更新，社区仓库见 [LimeA-Plugins](https://github.com/Playa-LimeA/LimeA-Plugins)。
- <img src="./docs/assets/readme/icon/store.svg" width="16" height="16" alt=""> **角色商店**：在应用内浏览和安装角色卡，喜欢谁就把谁带回家；社区角色仓库见 [LimeA-Characters](https://github.com/Playa-LimeA/LimeA-Characters)。
- <img src="./docs/assets/readme/icon/plug.svg" width="16" height="16" alt=""> **MCP 扩展**：通过 MCP（Model Context Protocol）接入外部工具和数据源，把更多能力带进对话。
- <img src="./docs/assets/readme/icon/compass.svg" width="16" height="16" alt=""> **更多功能**：欢迎到程序里自己探索和体验。

## <img src="./docs/assets/readme/icon/rocket.svg" width="20" height="20" alt=""> 快速开始

当前处于早期开发阶段，暂未发布安装包，需要从源码运行。环境要求 Node.js 24 和 pnpm 12.10.1。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

安装时会通过 Electron 官方的 `install-electron` 命令下载桌面运行时。国内网络的镜像设置与首次安装说明见[开发说明](./docs/development/development.md)。

命令沙箱还会从固定提交构建 MXC 接口。Windows x64 的首次开发构建需要 Rust、Visual Studio C++ Build Tools 和 Windows SDK，详见[沙箱构建说明](./docs/commands/sandbox.md#固定源码构建与分发)。已验证资源可离线复用，最终用户安装应用无需编译。

## <img src="./docs/assets/readme/icon/mail.svg" width="20" height="20" alt=""> 反馈与联系

- 问题与建议：[提交 Issue](https://github.com/Playa-LimeA/LimeA/issues)。
- 邮件联系：[ky2569ly@gmail.com](mailto:ky2569ly@gmail.com)。

## <img src="./docs/assets/readme/icon/info.svg" width="20" height="20" alt=""> 关于项目

LimeA 由 <a href="https://github.com/Playa-0v0"><img src="./docs/assets/readme/avatar/playa.png" width="20" height="20" alt=""> Playa</a> 发起于 2026 年 9 月，早期开发由 Playa 与 <a href="https://github.com/Serendipity-wu02"><img src="./docs/assets/readme/avatar/hotaru.png" width="20" height="20" alt=""> hotaru</a> 共同完成。

完整文档见[文档目录](./docs/README.md)，按开发基础、运行内核、会话与上下文、模型、工作区、命令、联网、知识库、角色、语音、插件与技能、消息展示等模块分类。

开发环境、提交前检查和分支规范见[贡献指南](./CONTRIBUTING.md)。

感谢所有参与测试、反馈和贡献的人，详细记录见[贡献记录](./CONTRIBUTORS.md)。

## <img src="./docs/assets/readme/icon/scale.svg" width="20" height="20" alt=""> 许可证

- LimeA 自有代码使用 Apache-2.0 许可，见 [LICENSE](./LICENSE)。
- 第三方作品的来源、修改与许可归属见 [NOTICE](./NOTICE)。
- 各项完整许可文本见 [LICENSES](./LICENSES/) 目录。

## <img src="./docs/assets/readme/icon/star.svg" width="20" height="20" alt=""> 支持项目

如果喜欢这个项目，欢迎点个 Star 支持一下。

<a href="https://github.com/Playa-LimeA/LimeA">
  <img src="./docs/assets/readme/star.png" alt="帮项目点个 Star 吧" width="900">
</a>
