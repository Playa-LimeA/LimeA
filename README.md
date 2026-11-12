# LimeA

开源、本地运行的桌面智能体应用。支持模型配置、持久会话、工作区、文件与命令工具；运行状态和关键记录保存在本机。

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

当前已验收 Windows x64 的命令执行：受限档位支持 PowerShell 7、CMD 和 PowerShell 5.1；Git Bash 仅在完全访问档位可用。macOS、Linux 和 Windows arm64 的命令入口目前拒绝执行，不能将其他平台的 Electron 打包能力视为命令沙箱已支持。平台边界与验收记录见[沙箱说明](./docs/commands/sandbox.md)。

## 开发

使用 Node.js 24 和 pnpm 12.10.1。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

安装时会通过 Electron 官方的 `install-electron` 命令下载桌面运行时。国内网络的镜像设置与首次安装说明见[开发说明](./docs/development/development.md)。

命令沙箱还会从固定提交构建 MXC 接口；Windows x64 的首次开发构建需要 Rust、Visual Studio C++ Build Tools 和 Windows SDK，详见[沙箱构建说明](./docs/commands/sandbox.md#固定源码构建与分发)。已验证资源可离线复用，最终用户安装应用无需编译。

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

`pnpm start` 运行已有构建产物。模型、会话、工作区、文件工具和命令工具均按应用当前实现接入；各能力的限制和验证范围见下方文档。

## 文档

- [完整文档目录](./docs/README.md)：按阅读目标和功能分类浏览全部公开文档。
- [开发说明与启动模块](./docs/development/development.md)
- [国际化约定](./docs/development/i18n.md)
- [模型目录与单次调用](./docs/models/models.md)
- [单轮运行内核](./docs/harness/harness.md)
- [子代理设计与首版使用](./docs/harness/subagents-design.md)
- [模型请求重试与响应详情](./docs/models/model-retry.md)
- [运行限制与默认值索引](./docs/development/runtime-limits.md)
- [工作区与会话绑定设计](./docs/workspace/workspaces.md)
- [侧边文件树与只读文件预览](./docs/workspace/file-browser.md)
- [聊天中的文件引用](./docs/workspace/file-references.md)
- [命令沙箱接入与初始化设计](./docs/commands/sandbox.md)
- [命令工具设计与实施验收](./docs/commands/command-tool-design.md)
- [数据库访问方案与验证](./docs/development/database.md)
- [OAuth（开放授权）网关实现与接入](./docs/plugins/oauth-gateway.md)
- [技能（SKILL.md）](./docs/plugins/skills.md)
- [第三方来源声明](./NOTICE)

LimeA 自有代码使用 Apache-2.0 许可，见 [LICENSE](./LICENSE)。第三方作品的来源、修改与许可归属见 [NOTICE](./NOTICE)；AI Elements 参数与结果组件的衍生文件同样按 Apache-2.0 分发，完整条款见 [LICENSES/AI-Elements-LICENSE.txt](./LICENSES/AI-Elements-LICENSE.txt)。
