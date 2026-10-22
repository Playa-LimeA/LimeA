# LimeA

开源、本地运行的桌面智能体应用。支持模型配置、持久会话、工作区、文件与命令工具；运行状态和关键记录保存在本机。

## 技术栈

| 层           | 当前技术                                                                                                             | 用途                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 桌面与语言   | Electron 44.7、Node.js 24、TypeScript 7.0                                                                            | 桌面宿主、主进程服务与类型检查                                        |
| 界面与构建   | React 19.3、Vite 8.3、electron-vite 6、Tailwind CSS 4.3；Radix UI 1.7、Ant Design X 2.9、Ant Design 6.6、Mantine 9.7 | 桌面界面、样式与开发构建                                              |
| 模型调用     | AI SDK 7、OpenAI、Anthropic 与 OpenAI 兼容协议适配器、`@limea/model-catalog`                                         | 模型请求、供应商协议适配和模型目录                                    |
| 运行与扩展   | LimeA Harness、Cordis 4.0                                                                                            | 管理运行状态、工具调度、取消恢复及界面插件生命周期                    |
| 数据持久化   | SQLite，通过 Node.js 内置 `node:sqlite` 和独立工作线程访问；Umzug 3.8、Zod 4                                         | 持久化会话、运行和工具记录，管理结构迁移与数据校验                    |
| 命令隔离     | Windows x64 使用固定源码 MXC 和 `@anthropic-ai/sandbox-runtime` 0.0.79 的网络代理                                    | 按权限档位隔离命令执行；具体解释器与限制见[沙箱说明](docs/sandbox.md) |
| 本地化与验证 | i18next 26、Node.js 内置 `node:test`、Playwright 1.64、electron-builder 26                                           | 多语言、自动化测试与应用打包                                          |

当前已验收 Windows x64 的命令执行：受限档位支持 PowerShell 7、CMD 和 PowerShell 5.1；Git Bash 仅在完全访问档位可用。macOS、Linux 和 Windows arm64 的命令入口目前拒绝执行，不能将其他平台的 Electron 打包能力视为命令沙箱已支持。平台边界与验收记录见[沙箱说明](docs/sandbox.md)。

## 开发

使用 Node.js 24 和 pnpm 12.10.1。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

安装时会通过 Electron 官方的 `install-electron` 命令下载桌面运行时。国内网络的镜像设置与首次安装说明见[开发说明](docs/development.md)。

命令沙箱还会从固定提交构建 MXC 接口；Windows x64 的首次开发构建需要 Rust、Visual Studio C++ Build Tools 和 Windows SDK，详见[沙箱构建说明](docs/sandbox.md#固定源码构建与分发)。已验证资源可离线复用，最终用户安装应用无需编译。

```sh
pnpm check
pnpm test:tooling
pnpm typecheck
pnpm build
pnpm test
pnpm test:coverage
pnpm start
```

`pnpm check` 统一运行代码检查、格式检查、冻结迁移校验和类型检查。自动修复用 `pnpm lint:fix`，统一格式用 `pnpm format`；工具版本、兼容方案和排除范围见[开发说明](docs/development.md#代码检查与格式化)。

`pnpm test:coverage` 用 c8 采集源码覆盖率，报告写入已忽略的 `coverage/` 目录；统计范围和 Electron 进程的采集限制见[开发说明](docs/development.md#开发构建与验证)。

`pnpm start` 运行已有构建产物。模型、会话、工作区、文件工具和命令工具均按应用当前实现接入；各能力的限制和验证范围见下方文档。

## 文档

- [开发说明与启动模块](docs/development.md)
- [国际化约定](docs/i18n.md)
- [模型目录与单次调用](docs/models.md)
- [单轮运行内核](docs/harness.md)
- [模型请求重试与响应详情](docs/model-retry.md)
- [运行限制与默认值索引](docs/runtime-limits.md)
- [工作区与会话绑定设计](docs/workspaces.md)
- [侧边文件树与只读文件预览](docs/file-browser.md)
- [聊天中的文件引用](docs/file-references.md)
- [命令沙箱接入与初始化设计](docs/sandbox.md)
- [命令工具设计与实施验收](docs/command-tool-design.md)
- [数据库访问方案与验证](docs/database.md)
- [技能（SKILL.md）](docs/skills.md)
- [第三方来源声明](NOTICE)

LimeA 自有代码使用 MIT 许可，见 [LICENSE](LICENSE)。AI Elements 参数与结果组件的衍生文件使用 Apache-2.0 许可，来源与修改见 [NOTICE](NOTICE)，完整条款见 [LICENSES/AI-Elements-LICENSE.txt](LICENSES/AI-Elements-LICENSE.txt)。
