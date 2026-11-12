# LimeA

> 开源、本地运行的桌面智能体应用。

LimeA 提供固定的运行内核（Harness）和一套完整的默认界面，用户可以在本机管理模型、会话、工作区与角色，也可以按需安装能力插件或整体替换界面外观。

应用不要求登录，也不绑定单一角色或模型厂商。会话、运行状态和工具记录保存在本机 SQLite 数据库中，命令执行按权限档位隔离。

## 主要能力

- **会话与模型**：多会话模式、持久历史、上下文压缩与归档、模型目录与协议适配、请求重试和用量统计。
- **工作区与文件**：工作区与会话绑定、文件树与只读预览、聊天文件引用、本轮文件改动与差异查看，以及读写和搜索工具。
- **命令执行**：前后台命令、等待与停止、结果持久交付，以及按权限档位隔离的命令沙箱。
- **联网与知识库**：会话浏览器、网页抓取、联网搜索来源和本地知识库。
- **角色与语音**：角色卡、角色商店、音色档案与朗读。
- **插件与技能**：能力插件、工作区面板、界面插件、插件市场与技能目录。
- **本地优先**：无需登录，关键状态和记录保存在本机，不依赖远程服务。

## 快速开始

当前处于早期开发阶段，暂未发布安装包，需要从源码运行。

环境要求：

- Node.js 24
- pnpm 12.10.1

```sh
pnpm install --frozen-lockfile
pnpm dev
```

安装时会通过 Electron 官方的 `install-electron` 命令下载桌面运行时。国内网络的镜像设置与首次安装说明见[开发说明](./docs/development/development.md)。

命令沙箱还会从固定提交构建 MXC 接口。Windows x64 的首次开发构建需要 Rust、Visual Studio C++ Build Tools 和 Windows SDK，详见[沙箱构建说明](./docs/commands/sandbox.md#固定源码构建与分发)。已验证资源可离线复用，最终用户安装应用无需编译。

## 开发与验证

```sh
pnpm check
pnpm test:tooling
pnpm typecheck
pnpm build
pnpm test
pnpm test:coverage
pnpm start
```

`pnpm check` 统一运行代码检查、格式检查、冻结迁移校验和类型检查。自动修复用 `pnpm lint:fix`，统一格式用 `pnpm format`；工具版本、兼容方案和排除范围见[开发说明](./docs/development/development.md#代码检查与格式化)。

`pnpm test:coverage` 用 c8 采集源码覆盖率，报告写入已忽略的 `coverage/` 目录；统计范围和 Electron 进程的采集限制见[开发说明](./docs/development/development.md#开发构建与验证)。

`pnpm start` 运行已有构建产物。模型、会话、工作区、文件工具和命令工具均按应用当前实现接入；各能力的限制和验证范围见[文档目录](./docs/README.md)。

## 平台支持

当前已验收 Windows x64 的命令执行：受限档位支持 PowerShell 7、CMD 和 PowerShell 5.1；Git Bash 仅在完全访问档位可用。macOS、Linux 和 Windows arm64 的命令入口目前拒绝执行，不能将其他平台的 Electron 打包能力视为命令沙箱已支持。平台边界与验收记录见[沙箱说明](./docs/commands/sandbox.md)。

## 技术栈

按职责分层，每层只列承担该职责的组件。

| 层         | 组件                                                         | 用途                                     |
| ---------- | ------------------------------------------------------------ | ---------------------------------------- |
| 桌面宿主   | Electron 44.7 · Node.js 24                                   | 窗口生命周期、主进程服务与工具运行       |
| 类型与构建 | TypeScript 6.0 · Vite 8.3 · electron-vite 6                  | 类型检查与主进程/预加载/渲染三端打包     |
| 界面       | React 19.3 · Ant Design 6.6 · Ant Design X 2.9 · Mantine 9.7 | 渲染进程 UI 与组件库                     |
| 样式       | Tailwind CSS 4.3 · Radix UI 1.7                              | 主题令牌、排版与无样式基元               |
| 模型接入   | AI SDK 7 · OpenAI · Anthropic · OpenAI 兼容协议              | 模型请求与供应商协议适配                 |
| 模型目录   | `@limea/model-catalog`                                       | 离线模型元数据与能力解析                 |
| 运行内核   | LimeA Harness · Cordis 4.0                                   | 运行状态机、工具调度、恢复与插件生命周期 |
| 数据       | SQLite（`node:sqlite`）· Umzug 3.8 · Zod 4                   | 会话与运行记录持久化、结构迁移与校验     |
| 命令隔离   | MXC 沙箱 · `@anthropic-ai/sandbox-runtime` 0.0.79            | 按权限档位隔离命令执行                   |
| 本地化     | i18next 26                                                   | 界面多语言                               |
| 验证与打包 | `node:test` · Playwright 1.64 · electron-builder 26          | 自动化测试与安装包产出                   |

类型检查使用 TypeScript 6.0，另备原生编译器 7.0；两者通过包别名区分，详见[开发说明](./docs/development/development.md)。

## 文档

完整文档见[文档目录](./docs/README.md)，按开发基础、运行内核、会话与上下文、模型、工作区、命令、联网、知识库、角色、语音、插件与技能、消息展示等模块分类。

## 许可

LimeA 自有代码使用 Apache-2.0 许可，见 [LICENSE](./LICENSE)。第三方作品的来源、修改与许可归属见 [NOTICE](./NOTICE)；AI Elements 参数与结果组件的衍生文件同样按 Apache-2.0 分发，完整条款见 [LICENSES/AI-Elements-LICENSE.txt](./LICENSES/AI-Elements-LICENSE.txt)。

## 支持项目

如果喜欢这个项目，欢迎点个 Star 支持一下。

<a href="https://github.com/Playa-LimeA/LimeA">
  <img src="./docs/assets/readme/star.png" alt="帮项目点个 Star 吧" width="900">
</a>
