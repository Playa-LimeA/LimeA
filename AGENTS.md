# 仓库施工规范

本文件是仓库级编码指令入口。开工前先读 `docs/README.md` 和与任务直接相关的公开文档；`internal-docs/` 只保存本机设计背景与历史决策，已被 `.gitignore` 忽略，不维护，内容可能滞后。文档与代码冲突时，以当前实现和公开文档为准，先核实差异与已确认的决策再改，不静默改变架构选择。

## 开工前

- 公开文档是事实来源：开发命令、版本基线与启动流程见 `docs/development.md`；运行内核、数据库、命令沙箱、插件等各自有对应文档。
- 不要把公开文档链接到 `internal-docs/` 下的路径；那份目录不随仓库分发。
- 先看 `package.json` 的脚本再选命令，不要臆造。当前基线为 Node.js 24、pnpm 12.10.1。
- 工作区可能有用户未提交的改动；只改当前任务相关文件，不覆盖或顺手重构无关内容。

## 设计与实现

- 优先使用已有官方能力、成熟且维护中的库。说明替代了什么、引入成本和限制；只为 LimeA 的业务边界写适配层。
- 主进程入口保持精简，按生命周期、窗口、IPC（进程间通信）和应用服务拆分。渲染进程不直接访问 Node.js 或系统能力，跨进程能力只经受限 preload 桥接。
- 目录和模块边界以 `src` 现有结构和 `docs/` 公开文档为准；`internal-docs/architecture.md` 只作历史背景，不作为实现依据。不要为未来能力提前搭空壳框架。
- 相对 import 后缀跟随同目录现状：`src/application`、`src/backend`、`src/harness`、`src/integrations` 以及被 `node --test` 直接加载的模块使用 `.ts`；`src/main` 中有独立测试的 `settings`、`git`、`windows` 等使用 `.ts`，其余保持无后缀；`src/ui`、`src/renderer`、`src/plugins/renderer` 等只经 Vite 构建的代码保持无后缀。同一文件内不要混用。
- 模型目录在仓库内 `packages/model-catalog`（包名 `@limea/model-catalog`），规则、生成脚本和测试随包维护；改规则前读该包 `AGENT.md`。`packages/model-catalog/src/generated/catalog.ts` 是生成物，不可手改；改动后运行 `pnpm build:model-catalog`。模型调用复用 AI SDK 供应商包，应用只保留配置注入、能力收紧和必要参数适配。
- Harness（智能体运行与编排内核）拥有运行状态机、工具调度和恢复策略，不绑定单一模型供应商。SQLite（嵌入式关系数据库）是会话、任务、工具执行和恢复状态的事实来源，关键状态不得只留在进程内存。
- SQLite 使用 `node:sqlite`，由后台 `utilityProcess` 管理的数据库线程独占连接。迁移一经执行即冻结，只能追加；不得改写历史 SQL、清单摘要或账本编号。
- 命令执行按权限档位分流：Windows x64 的请求审批和自动审批走 MXC（微软进程隔离库）沙箱；完全访问使用当前用户进程树。Git Bash 仅在完全访问档位可用，受限档位按 PowerShell 7 → CMD → PowerShell 5.1 回退；沙箱失败不得自动降级为普通执行。macOS、Linux 和 Windows arm64 的命令入口当前拒绝执行。
- 插件只能在已开放的扩展点追加能力；界面外观和布局允许插件整体替换，Harness 核心状态机和主进程能力入口不可替换或绕过。
- 文件写入、命令等副作用先持久记录执行意图，再执行并记录结果。中断后无法证明是否完成的操作标为未知并提供核对路径，不自动重放。
- 依赖版本以 `package.json`、锁文件和 `docs/development.md` 为准。Electron 固定在 44 系列；类型检查使用 TypeScript 7 原生编译器，工具链使用 TypeScript 6 兼容包；升级前核对构建链与原生模块约束。

## 验证与交付

- `pnpm check` 是提交前门禁：冻结迁移校验、ESLint、Prettier 和全量类型检查。
- 先跑与改动直接相关的 `test:*` 脚本，再按影响范围扩大。涉及真实窗口、IPC 或数据库生命周期的用例使用对应 `:electron` 脚本；依赖构建产物的 Electron 测试先运行 `pnpm build`。大范围改动最后跑 `pnpm test:smoke`。
- 模型目录改动先 `pnpm build:model-catalog`，搜索来源改动先 `pnpm build:search-providers`；具体脚本见 `package.json` 和相关公开文档。
- 测试真实行为边界：持久化与重启恢复、取消、失败路径、权限和沙箱边界、渲染与主进程契约。不要只写重复实现本身的测试。
- 新增、重命名或删除公开文档时同步更新 `docs/README.md`；公开行为或契约变化时更新对应 `docs/` 文档。
- 不提交密钥、个人配置或被忽略的本地文档。提交标题使用单行 `type(scope): 中文描述`；`type` 仅用 feat、fix、refactor、perf、style、docs、test、chore、ci、build、revert；`scope` 用中文模块名；描述以动词开头，只说明一件事，不加句号。

## 沟通

- 默认使用简体中文，直接说明结论、改动、验证结果和限制。
- 专业英语术语、专有名词和行业缩写首次出现时，紧跟中文释义；后续可不再解释。
