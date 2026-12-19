# 开发说明

2026-10-21 把模型目录从跨仓库 Git 依赖并入本仓库 `packages/model-catalog`：包名和公开入口不变，应用侧引用不变；目录数据、生成脚本、快照校验和测试随包维护。构建入口改为 `pnpm build:model-catalog`，已接入 `dev`、`typecheck`、`build` 与相关测试脚本；`package.json` 不再固定上游提交，锁文件改为 workspace 链接。验证覆盖目录校验、目录测试、应用 typecheck、模型测试和 electron-vite 构建。

同日刷新 models.dev 快照到 `2026-10-21+9dac7ee9`：MiniMax 正式版 `MiniMax-M3.1-Flash` 进入四个渠道，预览版标记为弃用；上游集中把一批 2025 年语言模型标为 deprecated，应用可选条目从 426 降到 317。原生联网搜索扩到 MiniMax 的 Responses 协议（官方接口地址），Anthropic 兼容端点因搜索结果缺少 `encrypted_content` 且会返回 `pause_turn` 暂不接入。

按已通过的 SDK 能力门接入可见推理纵向路径：有序消息分块、旧库迁移、单事务派生正文、带实例／订阅／序号的快照交接和默认收起展示。复用已安装 AI SDK 公共读取器及 Radix Collapsible（可折叠组件），没有新增依赖；工具执行继续留在下一阶段。真实桌面测试使用本地模拟三协议接口，检查独立保存、取消、刷新和重启不重放。具体接口见[运行内核说明](../harness/harness.md)与[消息流依赖契约](../chat/ui-message-stream-contract.md)。

生产代码中的超时、重试、消息容量、分页、字段长度与窗口策略集中见[运行限制与默认值索引](./runtime-limits.md)。索引记录当前源码位置、是否可配置及修改时的联动关系，具体机制仍由所属模块文档说明。

## 分支模型

`dev` 是默认开发分支，也是日常开发的集成分支；`main` 是对外发布分支，只承载可发布状态。仓库的 PR（Pull Request，拉取请求）和分支合并都以 `dev` 为目标。

- 开工前同步 `dev`，再从 `dev` 切出任务分支；不在 `main` 上直接开发或提交功能改动。
- 提交改动时把 PR 的目标分支选为 `dev`。功能分支之间不做互相合并，统一合回 `dev`。
- 发布时由 `dev` 合入 `main`。紧急修复也先在 `dev` 修复，再沿这条路径进入 `main`，避免两条分支分叉。桌面版的发包和验收见[桌面版发布流程](./release-process.md)。
- 持续集成同时监听 `main` 和 `dev`，两边推送与 PR 都会执行 `pnpm check` 对应的静态门禁，见 `.github/workflows/checks.yml`。离线任务还包含 `pnpm test:models`、`pnpm test:ui-message-stream` 与 `pnpm test:model-retry`，依赖升级必须通过协议终态、界面读取器和持久重试契约检查；模型专项先安装 Electron 二进制以验证其 Node 模式入口，不启动桌面窗口。

## 环境与依赖

构建文件差异和工作区搜索原生模块需要稳定版 Rust（系统编程语言）、Cargo（Rust 包管理和构建工具）及当前平台的链接工具。Windows x64 使用 MSVC（微软 C++ 工具链）及 Windows SDK（开发工具包）。两个模块共用 [Cargo.lock](../../native/Cargo.lock)，首次构建需下载依赖。开发启动和内核构建会执行 `pnpm build:diff` 和 `pnpm build:workspace-search`，数据库构建只需前者。发布时在目标平台和架构构建，`out/native/` 下的两个扩展随应用解包到 ASAR（Electron 资源归档）外。用户无需安装 Rust。修改 Rust 源码后重新构建并重启应用。

`pnpm test:workspace-search` 核对遍历、取消、路径变化、文件名排序和缓存失效。`pnpm bench:workspace-search` 从本地 Git（版本控制系统）历史读取改写前的 `5d89d726`，需要本地包含该提交。脚本在临时目录复制当前 `src`，另建 1 万个文件，交替运行新旧实现。首轮单列，其余轮次报告中位数，逐轮核对扫描状态和结果。文件名搜索分别测量新建索引和缓存查询，均不包含界面输入等待或绘制。

`pnpm test:diff` 将原生输出与旧版 jsdiff（JavaScript 差异库）逐片段对照。`pnpm bench:diff` 比较预览、卡片统计、审查三个入口，首轮含加载时间单列，常规样本预热两次后交替执行 11 次取中位数。计时包含原生调用与结果传输，排除磁盘、数据库、工具预览的最终排版和界面绘制。出现超时的组不计算倍数。大面积改写另以双方相同的 10 秒预算运行 5 次，单独对比完整计算。

2026-10-27 思考强度改用现有 Radix Popover 与浏览器原生范围滑块，取消所有模型的额外“自动”选项。初始选择优先采用配置默认值，否则选受支持的 `high`，再回退到首个非关闭档位；这是输入框的应用策略，不改写模型目录或底层接口的省略参数语义。滑块显示值与请求携带的档位一致；只支持单档时不绘制滑杆，没有可调能力时继续隐藏控件。本条替代下文 2026-10-12 的自动选项约定。

思考开关参数映射由 LimeA 维护已核实的厂商与协议差异。复用已有供应商 SDK、自定义请求注入与 Radix Select，不引入新依赖；映射按渠道、模型及协议处理，供界面和后台共用。目录声明开关且允许关闭时提供开启/关闭两项，不能关闭或不支持思考时隐藏输入框控件；后台同样拒绝这些模型的显式开关选择，保留旧配置但不应用隐藏控件的推理覆盖。MiniMax M3 的 Chat 使用 adaptive/disabled，Anthropic 使用同一字段而缺省关闭，Responses 使用非 none/none，缺省关闭。官方明确 M2 系列和 M3.1-Flash-Preview 不能关闭，应用收紧目录中尚未纠正的结论。跨档案/模型/协议切换后读取当前映射默认值；在途运行捕获配置不随选择变化。

模型目录在仓库内 `packages/model-catalog` 维护；模型选择只展示包中现存的可用语言模型，不复制文档中的名单。接入新增的推理控制形态、关闭思考结论和温度支持；档位式控制按目录枚举开放，开关式与预算式配置需要明确的协议参数映射。新生成物尚未提供这些映射，界面显示目录事实，运行使用接口默认或已有显式自定义映射。目录明确不支持温度时不发送该参数。目录移除的模型仍保留在旧档案中供编辑，不删除凭据或自动替换为其他模型。

当前基线为 Node.js（JavaScript 运行环境）24、pnpm（包管理工具）12.10.1、Electron（桌面应用框架）44.9.1、TypeScript（带类型检查的开发语言）7.0.2、Vite（前端构建工具）8.3.4 和 electron-vite（Electron 构建与开发工具）6.0.0-beta.7。electron-vite 使用测试版以配套 Vite 8；其开发与构建路径已在 Windows 上验证，安装包验证留待交付阶段。

应用依赖还包括 React（界面开发库）19.3.0、Cordis（插件运行框架）4.1.0、electron-log（桌面日志库），以及[国际化依赖](./i18n.md)。Playwright（浏览器控制与测试工具）通过 Electron 适配器测试真实窗口，无需额外下载测试浏览器。

精确版本记录在 `package.json` 与 `pnpm-lock.yaml`。模型目录、三协议模型工厂与单次流式调用的实现和验证见[模型接入说明](../models/models.md)。SQLite 的正式迁移、最小仓储、备份恢复和后台生命周期已接入，见[数据库说明](./database.md)；模型运行、历史读取、输出快照与关闭等待已贯通，见[运行内核说明](../harness/harness.md)。

模型目录使用独立仓库的固定 Git（版本管理工具）提交。pnpm 安装时按包自身锁文件准备编译产物，应用类型检查和构建直接消费包的公开入口，不复制目录源码，也不执行数据刷新。对应构建许可记录在 `pnpm-workspace.yaml`，覆盖同一提交的 Git 与 GitHub 源码归档两种获取方式；升级时一同调整。当前固定提交已推送，干净远程安装验证通过。

2026-10-12 确认模型调用路线：三种协议统一使用 AI SDK（模型调用开发工具包）的供应商适配包，按档案保存的协议创建模型。Chat Completions（聊天补全协议）使用 `@ai-sdk/openai-compatible`，Anthropic Messages（Anthropic 消息协议）使用 `@ai-sdk/anthropic`，Responses（响应协议）使用 `@ai-sdk/openai` 的 `.responses()`。模型目录提供渠道、调用标识与各协议接口根地址，应用只保留配置校验、地址选择、能力收紧与事件映射。协议支持与真实接口连通分别判断；缺少对应协议地址时需要填写，不借用其他协议地址。

历史消息统一组装为 `ModelMessage`（统一模型消息格式），由适配器编码成目标协议，回应沿现有运行内核落库。首版接入范围为单轮文本流式调用，含跨协议继续历史、取消、超时和失败处理。多模态和原生搜索后续结合具体模型、渠道、协议和适配器接入；配置开关本身不改变运行能力。OpenAI 的 `openai` 与 Anthropic 的 `@anthropic-ai/sdk` 保留为后续原生能力选项，出现现成适配包未覆盖的实际需求时再引入。具体调用契约与验证见[模型接入说明](../models/models.md)。

2026-10-12 接入聊天推理强度：输入框使用现有 Radix Select，提供自动与当前渠道模型的目录原始档位；模型参数中的自定义推理映射优先，绑定的协议不匹配时明确提示，不套用到其他协议。目录只有支持声明而没有档位时保留自动，不猜测关闭能力或推理预算。自动使用自定义映射的默认档位，未配置映射时不额外发送推理字段；显式选择只作用于本次模型请求。切换模型、档案、协议或映射时重新读取选项，发送时捕获配置，后续选择不改变已经开始的运行。标准档位复用供应商适配器的推理选项，自定义映射仅将已校验的推理字段补入 SDK 编码的请求，不接管连接、消息、工具、输出预算或 Responses 会话策略。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

LimeA 的开发页面固定使用端口 `15173`，避免占用终端内其他 Vite 项目常用的 `5173`。端口已占用时启动直接失败，不自动换端口。修改前已经运行的开发实例需要停止后重新运行 `pnpm dev` 才会释放旧端口。

`.npmrc` 为当前国内开发环境设置了 npm 镜像。如果首次安装 pnpm 或 Electron 时遇到网络问题，在 PowerShell（Windows 命令环境）中使用：

```powershell
$env:COREPACK_NPM_REGISTRY = 'https://registry.npmmirror.com/'
npm install --global pnpm@12.10.1 --registry=https://registry.npmmirror.com/
$env:PNPM_CONFIG_REGISTRY = 'https://registry.npmmirror.com/'
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
pnpm install --frozen-lockfile
pnpm dev
```

pnpm 自身的版本下载使用用户或命令行指定的仓库，不能仅依靠项目 `.npmrc`；对应配置见 [pnpm 官方设置](https://pnpm.io/settings)。正常网络可以将项目仓库设置改为官方仓库。不要通过关闭证书验证解决下载问题。

CI 的静态门禁与本地使用同一条 `pnpm install --frozen-lockfile --ignore-scripts`。pnpm 12 会为锁文件中的每条依赖核对发布时间，并把元数据与校验结论缓存在 `~/.cache/pnpm`；工作流在包存储之外单独缓存了这个目录，锁文件未变时安装不再联网核对。去掉这份缓存不影响正确性，但每次安装都要重新拉取一千三百多条依赖的元数据，镜像变慢时会表现为 install 长时间没有输出，直至撞上 job 超时。

Electron 44.9.1 的 npm 包提供 `install-electron` 命令；项目 `postinstall` 调用它完成运行时安装，保留下载校验。跳过安装脚本时，启动前执行 `pnpm exec install-electron`。

### 技术栈

按职责分层，每层只列承担该职责的组件。

| 层         | 组件                                                         | 用途                                     |
| ---------- | ------------------------------------------------------------ | ---------------------------------------- |
| 桌面宿主   | Electron 44.9 · Node.js 24                                   | 窗口生命周期、主进程服务与工具运行       |
| 类型与构建 | TypeScript 6.0 · Vite 8.3 · electron-vite 6                  | 类型检查与主进程/预加载/渲染三端打包     |
| 界面       | React 19.3 · Ant Design 6.6 · Ant Design X 2.9 · Mantine 9.7 | 渲染进程 UI 与组件库                     |
| 样式       | Tailwind CSS 4.3 · Radix UI 1.7                              | 主题令牌、排版与无样式基元               |
| 模型接入   | AI SDK 7 · OpenAI · Anthropic · OpenAI 兼容协议              | 模型请求与供应商协议适配                 |
| 模型目录   | `@limea/model-catalog`                                       | 离线模型元数据与能力解析                 |
| 运行内核   | LimeA Harness · Cordis 4.1                                   | 运行状态机、工具调度、恢复与插件生命周期 |
| 数据       | SQLite（`node:sqlite`）· Umzug 3.8 · Zod 4                   | 会话与运行记录持久化、结构迁移与校验     |
| 命令隔离   | MXC 沙箱 · `@anthropic-ai/sandbox-runtime` 0.0.79            | 按权限档位隔离命令执行                   |
| 本地化     | i18next 26                                                   | 界面多语言                               |
| 验证与打包 | `node:test` · Playwright 1.64 · electron-builder 26          | 自动化测试与安装包产出                   |

类型检查使用 TypeScript 6.0，另备原生编译器 7.0；两者通过包别名区分。

## 代码检查与格式化

开发检查使用 ESLint（静态代码检查工具）、typescript-eslint（TypeScript 解析与规则）、React Hooks（组件钩子）规则和 Prettier（代码格式化工具），均为固定版本的开发依赖。ESLint 负责代码质量，Prettier 负责排版；`eslint-config-prettier` 关闭冲突格式规则，不通过 ESLint 执行格式化。

项目编译和类型检查继续使用 TypeScript 7.0.2。按[官方兼容方案](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-6.0)，`@typescript/native` 是 `typescript@7.0.2` 的安装别名，提供原有 `tsc` 命令；`typescript` 指向 `@typescript/typescript6` 兼容包，向 ESLint 提供 TypeScript 6 的编译器 API（应用编程接口）及独立 `tsc6` 命令。具体解析版本在锁文件中固定。不要将 `tsc6` 用于应用构建，也不要仅更新其中一个别名。

| 命令                | 用途                                                 |
| ------------------- | ---------------------------------------------------- |
| `pnpm lint`         | 检查源代码、测试和开发脚本，警告也会使检查失败       |
| `pnpm lint:fix`     | 执行检查工具提供的自动修复                           |
| `pnpm format`       | 按项目配置格式化受管理文件                           |
| `pnpm format:check` | 只检查格式，不写入文件                               |
| `pnpm check`        | 顺序执行代码、格式、冻结迁移和 TypeScript 7 类型检查 |
| `pnpm test:tooling` | 验证异步、钩子、导入边界规则及排除范围确实生效       |

完成依赖安装后，即使工作目录没有 `out/`，也可以直接运行 `pnpm check`。其中的 `pnpm typecheck:test` 会先调用 `pnpm build:test-artifacts`，依次构建搜索来源包、模型目录、执行层和存储层，再检查测试对 `out/execution` 和 `out/storage` 的引用。单独运行测试类型检查也会准备这些产物。

配置入口为 `eslint.config.mjs` 和 `.prettierrc.json`。规则从现成推荐集起步，类型信息使用当前主进程、预加载、渲染和构建配置；开启未处理异步调用、误用异步回调及对非异步结果使用 `await` 的检查，渲染层启用钩子调用与依赖检查。源码采用各自平台全局变量；Electron 集成测试同时包含宿主和页面中的代码。

导入边界复用 ESLint 的 `no-restricted-imports`（受限导入）和语法选择规则，同时覆盖静态及字符串字面量动态导入：渲染层通过 `shared` 契约和注入的服务访问业务；共享层不导入平台或业务实现；预加载只提供桥接；后台业务、数据库和模型接入不导入桌面界面及 Electron。当前应用层保留模型连接类型和目录查询，单轮执行已迁入 Harness（智能体运行与编排内核），真实适配器由后台装配注入。静态检查不能替代主进程的受限能力入口与运行时校验。

格式基准为两空格缩进、单引号、分号、尾逗号和 100 字符行宽。`.editorconfig` 同步编辑器基础习惯，`.gitattributes` 让项目自己维护的源码、配置及文档在各平台使用 LF（换行符）。构建产物、内部本地文档、第三方图标与许可、机器生成锁文件和冻结迁移由 `.prettierignore` 排除；冻结迁移仍由原有摘要检查保护。检查规则的例外必须局部注明理由；数据库聚合错误保留原始失败作为首因，后续回滚或关库错误仍保留在聚合列表中，不为满足规则覆盖首因。

内核的仓库内部依赖限于本层与共享模块，不导入基础设施、供应商接入或插件宿主实现。插件后台允许使用内核 `ports` 契约，禁止导入内核构造与调度实现、应用服务、后台装配以及桌面界面层。写入结果确认策略由可信后台投影到内部工具定义，审批与持久化核对保持原有路径；应用层整体不再直接引用基础设施与后台装配，只经本层端口由装配注入；已治理的服务另禁止引用供应商接入与插件层，仍直接使用供应商接入或插件宿主的少数服务见该方案。实施范围和结果矩阵见[内核与插件后台分层治理](../harness/harness-layer-boundaries-design.md)。

## 默认界面排版

右侧工作台的“文件”入口读取当前会话绑定的工作区；草稿使用当前选择的工作区。文件树按层读取，使用 `@headless-tree/core` / `@headless-tree/react` 管理层级、展开和键盘焦点，复用现有 TanStack Virtual 只挂载可见行，通过主题变量绘制细引导线。支持标签页、文件名/相对路径搜索、文件树显隐、行号、有界只读代码预览和阅读位置恢复，不提供编辑、文件操作、复选多选或编辑器检测。

Markdown 文件默认显示渲染预览，工具栏提供“代码 / 预览”切换，两个视图分别记住阅读位置。预览按需加载并复用聊天的 Streamdown 静态渲染、内容清理和正文主题样式，保留有界文件片段及截断提示；其他文件继续显示源码。

完整操作、搜索规则、预览边界和维护入口见正式[侧边文件树与只读文件预览](../workspace/file-browser.md)文档。

助手正文支持 `[文件名](相对路径)`、`#L42` 与 `#L42-L60` 文件引用，点击展开右栏并打开当前工作区的只读预览，指定行会临时切入代码模式并强调位置。引用解析在默认内容清理前校验相对路径，导航使用独立身份和每标签的绝对行锚点，重复点击、深行标签恢复及聚焦核对不依赖从文件头重放。文件引用规则动态注入，与工具开关解耦；不授予工具权限。格式、当前文件语义、失败状态与验证入口见[文件引用说明](../workspace/file-references.md)。

浏览属于用户主动的只读操作，限定当前工作区根，不进入模型工具审批队列，也不随工具权限模式扩大范围。受限预加载桥接经主进程绑定窗口/导航所有权，后台管理视图、根快照确认、目录订阅和取消；收起右栏、进入设置、切换工作区或窗口失效会释放资源。目录监听复用 Node.js 非递归 `fs.watch`，只覆盖根、展开目录和活动文件祖先，每视图最多 256 个；网络共享目录使用快照模式。自动刷新有局限时显示提示，聚焦或手动刷新会重新核对。

单目录完整快照最多 20,000 项/4 MiB（含信封），超限显示受限状态并可搜索对应目录，不伪报完整文件树。搜索复用已经校验的打包 ripgrep，只搜索文件名/路径；遵循工作区忽略规则，同时始终排除 `.git`、`node_modules`、`dist`、`build`、`out`、`coverage` 等目录。因此树中可见的 `.env` 若被忽略，不会出现在搜索结果里。候选扫描按工作区共享，取消一个查询不会终止其他视图仍在使用的扫描。

首版预览仅支持严格 UTF-8 与 UTF-8 BOM；GBK、GB18030、UTF-16 等显示明确的不支持编码状态，不自动猜测或替换损坏字符。每个窗口最多 256 KiB/2,000 行，超长行最多显示 8 KiB；后续窗口使用绑定版本的游标，文件改变后需要刷新。二进制、不支持编码和截断提供中英文说明；符号链接仅标记，不跟随。Shiki 在可终止的后台工作线程中高亮有限语言，超过准备/计算预算则保留纯文本；HTML/SVG 也作为转义源码显示。首版为单主窗口。

验证入口为 `pnpm test:files`（契约、实际文件系统、共享扫描、资源回收与大目录）和 `pnpm test:files:electron`（真实桌面交互）。完整构建会生成独立的 `highlight-worker.cjs`，打包时解包到 ASAR 外；不要仅复制主进程入口遗漏该文件。正式性能测量须区分进程冷启动、热视图和系统文件缓存，样例数据不代表所有机器达到同样延迟。

字体族、界面基准字号、字重、行高和字距统一在 `src/ui/default/theme/tokens.css` 定义。默认基准 `--ui-font-size: 14px`；改变它会同步调整侧栏、聊天、设置内容、表单、弹窗与模式切换的文字。尺寸与间距也从同一文件读取，独立于字号，不修改根字号或应用缩放。

| 用途                         | 变量                | 默认字号 |
| ---------------------------- | ------------------- | -------- |
| 正文、导航、字段值和主要操作 | `--ui-text-base`    | 14px     |
| 说明、辅助信息               | `--ui-text-caption` | 13px     |
| 小标签、分组标题             | `--ui-text-sm`      | 12px     |
| 紧凑快捷键与占位标记         | `--ui-text-xs`      | 11px     |
| 聊天输入文字                 | `--ui-text-input`   | 15px     |
| 分区与弹窗标题               | `--ui-text-lg`      | 16px     |
| 档案标题                     | `--ui-text-xl`      | 20px     |
| 页面标题                     | `--ui-text-title`   | 26px     |

上述字号按基准的固定差值派生。代码块和推理映射编辑使用独立的 `--code-font-size: 13px`，字体族仍集中管理。新增样式按文字用途引用变量；基础组件使用 Tailwind 的 `text-ui-base`、`text-ui-caption`、`text-ui-sm` 等映射，避免局部固定字号与默认 `text-sm`、`text-base` 混用。

外观设置页的“消息排版”可以覆盖聊天 Markdown 的正文字号、行高、字距、段落间距、三级标题字号、标题上下间距和加粗字重。取值由 `appearanceSettingsSchema` 校验范围和类型，持久化在 `appearance.json`，启动时与主题色一起写成根元素内联变量（`--ui-message-*`、`--ui-tracking-prose`）；值等于默认值时移除内联变量，默认排版仍以 `tokens.css` 为准。

同一页可以切换深色与浅色，并分别保存窗口底色、内容底色与面板底色（`--shell-canvas`、`--background`、`--panel`）。深色默认面板底色为 `#121314`，浅色为 `#f6f7f9`；右侧工作区、文件差异和工具代码面板共用。为避免内联样式压过壁纸插件的透明规则，这三项写入的是 `--ui-theme-shell-canvas`、`--ui-theme-background`、`--ui-theme-panel` 覆写变量，`tokens.css` 用 `var(--ui-theme-*, 默认值)` 取用。壁纸只在工作区表面合成透明材质，语义色保持实色。令牌审查、第三方配色和兼容边界见[界面主题说明](./appearance.md)。

颜色和排版实时预览，连续修改合并保存；关闭取色器或提交滑块时立即保存待处理值。每个取色器里的“恢复默认”只重置当前主题的当前颜色；页面底部“恢复全部外观默认值”同时恢复深色主题、重点色、两套底色和消息排版，立即保存并清除相应的内联覆盖。新修改会使旧保存回包失效，避免旧值覆盖后续调整；保存失败时回退到最后保存成功的值并显示错误。

外观设置的存储与变量回归使用 `pnpm test:appearance`；真实桌面的预览、重启读回、恢复默认、保存回包顺序和失败回退使用 `pnpm test:appearance:electron`。

重点色除六个预设外还支持自定义：自定义色不写死三元组，渲染时按相对亮度选深色或白色文字，并按同一色相提亮 32% 生成 focus 环（`resolveAccentPalette`）。

思考滑块消费同一重点色：普通填充通过 CSS 相对 OKLCH 颜色限制亮度与彩度，最高档使用预设色的精调终点；自定义色的终点沿色相偏移 30 度、略微降低亮度并限制彩度，黑白灰保持中性。`#68CA80` 作为中亮度绿的视觉参考。刻度、粒子和滑块统一为白色；很亮的重点色提高刻度与粒子的不透明度。派生配色写入 `--ui-reasoning-*`，不改成功色或图表色，不新增保存字段；恢复默认同时清除派生色覆盖。

## 默认界面尺寸与间距

复用 Tailwind 的间距机制和现有 shadcn/ui 组件，统一消费 `tokens.css`。`--ui-space-unit: 4px` 是当前布局疏密基准；它映射到 Tailwind 的 `--spacing`，因此 `gap-2`、`px-3` 等实用类和样式表中的间距变量一起调整。档位沿用 0.5、1、1.5、2、2.5、3、4、5、6、7、8、9、10、12、14、16 倍基准；同一用途使用命名变量，避免新增相邻但不一致的零散数值。

| 用途                             | 变量                                                   | 默认值                    |
| -------------------------------- | ------------------------------------------------------ | ------------------------- |
| 图标与文字、相邻操作、标签与字段 | `--ui-gap-icon`、`--ui-gap-controls`、`--ui-gap-field` | 8px                       |
| 导航行间距                       | `--ui-gap-nav`                                         | 4px                       |
| 表单网格、弹窗内容间距           | `--ui-gap-grid`                                        | 16px                      |
| 分区间距                         | `--ui-gap-section`                                     | 24px                      |
| 分区、弹窗内边距                 | `--ui-padding-section`、`--ui-padding-dialog`          | 20px                      |
| 紧凑、小号、常规、大号控件       | `--ui-control-xs/sm/md/lg`                             | 24 / 32 / 34 / 40px       |
| 导航行高度                       | `--ui-control-nav`                                     | 常规控件高度              |
| 操作图标                         | `--ui-icon-xs/sm/md/lg/xl`                             | 12 / 14 / 18 / 20 / 24px  |
| 三级图标：页面内分组标题         | `--ui-icon-level-3`                                    | 18px，复用 `--ui-icon-md` |
| 厂商品牌图标                     | `--ui-icon-brand`                                      | 32px                      |
| 小标签、导航、按钮、字段、大圆角 | `--ui-radius-xs/sm/md/input/lg`                        | 4 / 6 / 8 / 10 / 12px     |

基础组件使用 `h-control-md`、`size-control-sm`、`size-icon-md`、`rounded-input` 等映射。SVG（可缩放矢量图）与图片品牌组件都支持读取相同的图标变量。开关尺寸及滑块位移由同组开关变量计算，继续使用 Radix（无样式交互组件库）处理语义、焦点与键盘操作。

三级图标表示页面内分组标题的图标用途，不对应 HTML 的 `h3` 标签。所有页面的同类图标统一读取 `--ui-icon-level-3`，不按文字字号或页面单独指定宽高。设置页的 `.settings-preference-heading > svg` 与 `.settings-profile-section-heading h3 > svg` 已由公共样式自动应用；其他标题结构使用 `size-icon-level-3`。调整该变量即可同步所有同类图标，不改变按钮、侧栏导航和厂商品牌图标的尺寸。图标颜色继续遵循所属标题的公共主题规则。

设置卡片统一采用浏览器控制页确认的样式，由 `theme/settings.css` 管理底色、细边框、圆角、分组标题与设置行间距。`.settings-preference-group`、排版分组、模型档案和用量卡片共用 `--settings-card-background`；设置行复用 `.command-setting-row`，页面说明统一由 `.settings-page-header` 管理。浏览器与子代理页仅保留各自的布局和交互样式，不再单独覆盖卡片外观。

外壳留边、分栏间隙、聊天/设置/弹窗最大宽度、顶部栏高度、输入框圆角与叠层参数也在此文件集中命名；它们保留已有视觉比例，独立于布局疏密基准。断点、拖动分栏的百分比与最小尺寸限制、虚拟列表的测量与估算仍由各自的响应式和交互逻辑管理；1px 边框、定位修正与正文内部相对行距保留其原本含义。

标题栏的 Work、Chat、Code、Learn、Craft 五档复用 Mantine 的 `SegmentedControl`（分段选择控件），同时导入其 `FloatingIndicator`（浮动选中指示器）样式，保证选中底板和标签重合。模式当前只切换选中态，均保留功能占位。Work 使用 Lucide 的 `Monitor`，Code 使用 `Code`，Craft 使用 `PencilSparkles`。尺寸与颜色统一读取 `tokens.css` 的 `--ui-mode-*`：`height` 控制总高度，`inset` 控制内缩，`padding-inline` 控制每项左右留白，`icon-gap`、`icon-size`、`font-size` 控制图文比例，`radius`、`item-radius` 控制圆角。选中底色与文字色默认跟随 `--primary`、`--primary-foreground`，其余底色、边框、文字及焦点读取现有主题变量；动画时长也集中配置并支持减少动态效果。窄于 760px 时保留五个图标和可访问名称，收起可见文字以避免与窗口按钮重叠。

全局滚动条统一在 `theme/scrollbar.css` 声明：以 `*` 选择器给所有元素设置 `scrollbar-width: thin` 和 `scrollbar-color`，颜色取 `--ui-scrollbar-thumb`（滑块，默认 `#414141`）与 `--ui-scrollbar-track`（底槽，默认透明），因此所有可滚动容器都是无底色的细滑块。业务样式表不再单独声明滚动条颜色。这里只用标准属性、不写 `::-webkit-scrollbar`：一旦存在 WebKit 伪元素规则，Chromium 会改走旧渲染路径并忽略 `scrollbar-color` 和 `scrollbar-width`，两套写法无法共存。代价是失去滑块悬停变亮的反馈。

标题栏左上角使用侧栏开关：悬停或键盘聚焦时竖线缩短、箭头浮现，收起后箭头反向。按钮尺寸、图标尺寸、动画时长在 `tokens.css` 的 `--ui-sidebar-toggle-*` 配置，颜色跟随现有主题，支持减少动态效果。工作区及设置页共用 `react-resizable-panels` 的可折叠侧栏；收起时内容不可聚焦，主区域扩展。现有 `limea-shell-v2` 布局记录保存收起状态，`limea-shell-expanded-v1` 保存最近展开布局，以便重启后恢复之前的侧栏宽度；它们都属于渲染进程的本地界面偏好。

工作区右上角复用同一开关的水平镜像，空白首页和会话页面均可收起／展开右侧栏。右侧栏收起时隐藏并禁用分隔条，避免通过边缘拖出；展开时保留调宽功能。`limea-workspace-v2` 和 `limea-workspace-expanded-v1` 分别保存当前布局及最近展开布局，重启后同步按钮状态并恢复宽度。隐藏的右侧栏同样不可聚焦；设置页不会显示此入口。

## 启动模块

| 模块                                     | 当前职责                                                         |
| ---------------------------------------- | ---------------------------------------------------------------- |
| `src/main/index.ts`                      | 调用启动流程和失败处理，保持薄入口                               |
| `src/main/bootstrap/early-startup.ts`    | 应用名称、开发数据目录、单实例资格与早期激活请求                 |
| `src/main/bootstrap/start-main.ts`       | 装配宿主后接管窗口激活并打开主窗口，后台存储就绪后发布启动状态   |
| `src/main/bootstrap/compose-host.ts`     | 创建窗口、登记 IPC（进程间通信）与生命周期，提供统一清理入口     |
| `src/main/windows/window-manager.ts`     | 创建、装载、显示、聚焦和销毁主窗口，保存窗口偏好并响应显示器变化 |
| `src/main/windows/window-placement.ts`   | 首次默认尺寸、目标显示器选择与可见边界修正                       |
| `src/main/windows/window-state-store.ts` | 校验、合并和原子保存正常窗口边界与最大化状态                     |
| `src/main/lifecycle/app-lifecycle.ts`    | 应用激活、无窗口时保留宿主与两段式异步退出                       |
| `src/main/lifecycle/app-tray.ts`         | 原生托盘的打开、退出入口和资源清理                               |
| `src/main/lifecycle/startup-state.ts`    | 宿主启动状态、状态修订号及订阅；退出保持为终态                   |
| `src/main/ipc/desktop-ipc.ts`            | 接收主界面请求，返回真实应用及运行时版本                         |
| `src/main/backend`                       | 启动、监控和等待后台，转发数据库启动阶段，退出时等待关闭确认     |
| `src/backend`                            | 独立后台入口，装配数据库客户端并协调初始化与退出                 |
| `src/application/ports`                  | 无平台副作用的业务仓储接口                                       |
| `src/infrastructure/database`            | 独立数据库线程、冻结迁移、仓储实现、分页、备份和离线恢复         |
| `src/preload`                            | 通过 Electron 内置桥接暴露应用信息、启动状态快照和状态订阅       |
| `src/renderer`                           | 创建服务客户端和翻译实例，挂载界面，提供加载失败恢复页           |
| `src/plugins/renderer`                   | 界面契约与 Cordis 挂载、替换、卸载适配                           |
| `src/ui/default`                         | 默认工作区、设置页与聊天界面；通过注入的服务访问业务数据         |
| `src/shared`                             | 跨进程契约、通信频道和基础翻译资源                               |

主进程不导入默认界面，也不在窗口模块启动业务核心。默认界面不导入 Electron，通过宿主注入的服务工作。用户界面将使用同一挂载契约；当前尚未实现外部插件安装、选择与分发。

默认界面通过 `createUiHost().replace()` 装载。替换前等待旧插件清理；挂载失败后清理其资源，允许重新挂载可用界面。Cordis 负责插件生命周期，LimeA 只维护界面容器和公开接口适配。

正常启动会装配 SQLite（嵌入式关系数据库）后台，完成数据版本与历史摘要核对、必要升级和遗留运行恢复后再发布宿主就绪。主进程不持有连接；Harness（智能体运行与编排内核）使用后台注入的仓储，界面通过受限桥接访问业务服务与启动状态。

## 窗口尺寸与恢复

没有已保存窗口偏好时，主窗口按主屏可用工作区的 88% 宽、90% 高居中打开，默认尺寸上限为 2000×1200；在屏幕边缘至少留 16 个设备无关像素。窗口通常最小为 840×560，小屏幕会收缩最小尺寸以保证窗口能放进工作区。可用工作区由 Electron 的 `screen` 提供，包含系统缩放后的坐标并避开任务栏，不自行换算物理分辨率。

后续启动恢复用户上次正常窗口的位置、尺寸和最大化状态，不再按比例重新计算，也不限制用户已保存尺寸为首次打开的上限。屏幕断开、分辨率或任务栏变化时，将窗口边界修正到当前显示器的工作区；原位置完全不可见则在主屏居中。最大化的可见窗口交给系统适应当前屏幕，还原时修正正常边界。

窗口偏好由主进程保存到 `userData/settings/window-state.json`，与模型配置分开。移动或缩放停顿 250ms 后合并写入，先写临时文件再重命名替换；正常退出等待最后一次保存完成。使用 `getNormalBounds()` 保留正常窗口边界，最小化不覆盖最大化状态。文件缺失、损坏或写失败只影响窗口偏好，不阻断启动或退出；异常退出可能丢失尚未合并写入的最新调整。

## 启动状态与异步退出

当前宿主状态为 `starting`（正在启动）、`shell-ready`（桌面宿主就绪）、`failed`（启动失败）和 `quitting`（正在退出）。主进程维护事实，界面通过 `getStartupState()` 和 `onStartupStateChanged()` 读取与订阅；修订号避免迟到的快照覆盖新状态。快照还包含数据库打开、等待锁、检查、备份、迁移、提交、恢复和就绪阶段；退出后不再接受迟到的启动更新。

宿主、窗口、IPC 和早期启动清理的 `dispose()` 契约为 `Promise<void>`（无返回值的异步完成结果）。调用者必须等待完成；重复调用复用同一个清理结果。纯粹撤销事件监听的函数仍是同步操作。

正常退出直接复用 Electron 的事件和退出方法：

1. `before-quit`（退出前事件）同步执行 `preventDefault()`（阻止默认行为），标记正在退出，发起一次共享清理。
2. 等待宿主 `dispose()`。清理期间保留退出拦截器，重复退出请求不会跳过等待；激活请求也不会重新打开窗口。
3. 清理成功后放行最终 `app.quit()`，在 `will-quit`（最终退出前事件）撤销生命周期监听。

Windows、macOS 和 Linux 共用关闭策略。关闭按钮收起主窗口并保存窗口边界，后台继续调度定时任务，已有浏览器视图保留窗口宿主。托盘菜单和应用图标都可重新显示窗口，托盘不可见时可从应用图标回到个人菜单。托盘和个人菜单里的「退出 LimeA」使用同一异步退出流程。

组合根先撤销早期激活入口，然后等待后台排空已接受仓储操作、保存活跃运行的中断状态、关库并等待线程和进程退出，最后撤销 IPC 并销毁窗口。清理期间通信与窗口保留，不为退出提示额外延迟。

单个清理失败不会跳过其余步骤；宿主汇总错误，退出适配记录失败，以非零退出码结束。启动失败也等待已创建宿主的清理后再报告错误。所有后台、存储和插件清理应登记在窗口销毁之前；具体模块接入时需定义自己的取消和关闭等待期限，当前不增加空壳服务或全局超时策略。

该流程处理正常退出。系统强制结束与 Windows 系统关机不保证执行退出事件，关键业务事实仍需在运行时持久保存。事件行为见 [Electron 官方应用文档](https://www.electronjs.org/docs/latest/api/app#event-before-quit)。

## 开发、构建与验证

| 命令                                          | 作用                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| `pnpm dev`                                    | 启动开发服务器和桌面窗口；界面热更新，主进程变更重启，预加载变更重载页面  |
| `pnpm typecheck`                              | 分别检查主进程、预加载、渲染、构建配置、模型接入模块与数据库验证程序      |
| `pnpm build`                                  | 校验冻结迁移与类型后生成桌面产物、数据库迁移资源和独立模型接入产物        |
| `pnpm test:models`                            | 编译模型接入模块，离线验证目录、模型工厂、供应商请求与流式生命周期        |
| `pnpm smoke:models --list`                    | 离线列出当前接通渠道的可用调用模型名                                      |
| `pnpm smoke:models`                           | 加载 `.env.local`，发送一次真实文本流式请求，详见模型接入说明             |
| `pnpm test:sqlite`                            | 编译数据库验证程序，验证开发 Node、真实 Electron 辅助进程、线程与归档路径 |
| `pnpm test:database`                          | 验证正式迁移、最小仓储、重启、中断、事务、分页和备份恢复                  |
| `pnpm test:annotations`                       | 验证图片标注清单序列化、宿主时间戳与快照就绪门禁                          |
| `pnpm test:database:electron`                 | 构建并验证生产后台与数据库线程在真实 Electron 归档中的生命周期            |
| `pnpm test:window-state`                      | 验证首次比例、小屏幕、多个显示器、边界修正、偏好校验与写入失败            |
| `pnpm test:window-state:electron`             | 构建并验证真实窗口重启恢复、最大化与最小化退出                            |
| `pnpm check:database-migrations [发行版引用]` | 检查实际 SQL 摘要和历史冻结内容，发布时指定上一发行版                     |
| `pnpm test:coverage`                          | 编译可测模块并用 c8 采集核心离线用例的源码覆盖率                          |
| `pnpm test:coverage:full`                     | 在应用全量 `pnpm test:smoke` 上采集覆盖率，含真实 Electron 用例           |
| `pnpm start`                                  | 运行现有构建产物                                                          |
| `pnpm test:smoke`                             | 构建后发现并串行运行应用、内置包的全部 Node 测试，包含真实桌面用例        |
| `pnpm test:relay`                             | 在授权中转服务自己的运行环境中执行类型、静态、格式与测试检查              |
| `pnpm test:packaged`                          | 验证已有 Windows x64 解包产物的依赖、许可文件与真实命令隔离               |
| `pnpm test`                                   | 依次运行应用全量测试与授权中转服务检查                                    |

`pnpm test:smoke` 使用 Node.js 内置文件匹配与测试运行器，自动发现 `src/`、`tests/`、`packages/` 下的 `*.test.ts`，新增用例无需更新手工清单。入口向测试进程提供 `LIMEA_KNOWLEDGE_BUILD_DIRECTORY=out` 的绝对路径，实际验证文档解析工作线程与构建资源。`node scripts/run-tests.mjs --list` 可检查实际清单。授权中转服务使用独立锁文件与测试运行时，首次运行 `pnpm test` 或 `pnpm test:relay` 前需执行 `pnpm --dir services/oauth-relay install --frozen-lockfile`。

打包沙箱用例需要未压缩的 Windows x64 发行产物，单独执行并记录结果：先 `pnpm build`，再 `pnpm exec electron-builder --dir --win --x64 --publish never`，最后 `pnpm test:packaged`。打包必须等待构建结束；验证与其他真实沙箱测试串行运行，避免共享代理端口竞争。普通全量入口不重复打包，此用例由独立脚本承担。

构建复用 electron-vite；主进程和预加载输出为 CommonJS（Node 模块格式），预加载的应用代码打进单个文件，以适配 Electron 沙箱。渲染产物使用相对资源路径，直接从本地文件装载。开发模式按需要允许热更新脚本与本地连接，构建产物使用独立的 CSP（内容安全策略）。CSP 由 `electron.vite.config.ts` 的 `limea-content-security-policy` 插件在构建期注入渲染层 HTML，策略本身不写在 `src/` 下。`font-src` 必须保留 `data:`：KaTeX 的伸缩定界符字体（`KaTeX_Size3`）在构建时被内联为 `data:` URL，缺失该来源会让浏览器拦截字体并回退到系统字体，大号括号不再伸展。资源被 CSP 拦截时不会产生 `requestfailed`，只能从控制台错误发现，因此 `tests/markdown-math-electron.test.ts` 与 `tests/markdown-xss-electron.test.ts` 直接断言控制台没有策略拦截，并核对 `document.fonts` 的真实加载状态。

覆盖率用 c8 采集，配置见 `.c8rc.json`。tsc 构建打开 source map（源映射），报告行号直接对应 `src` 下的 TypeScript 源码，输出到已忽略的 `coverage/` 目录，含终端表格、lcov 与 HTML。统计范围是后台可执行模块：`.tsx` 界面组件、`src/renderer` 和语言包不计入。需要知道三点：`pnpm test:coverage` 只跑离线用例，因此 `src/main`、`src/preload` 与界面代码在报告中记为 0，这表示它们由真实 Electron 用例覆盖而不是没有验证；真实 Electron 用例在独立进程运行，Electron 不写 `NODE_V8_COVERAGE`，`pnpm test:coverage:full` 同样拿不到窗口、IPC 与预加载的执行数据，这部分目前只有行为断言，没有行级数据；`src/application/ports`、`src/harness/ports` 等只有类型没有运行时代码的文件同样记为 0。

启动测试覆盖真实版本桥接、主界面隔离、页面重载、重复激活、单实例、正常退出与重启，以及语言切换、重载和重启后的偏好恢复；真实窗口同时核对两次退出事件的拦截与放行、退出状态发布和窗口关闭路径。生命周期测试覆盖异步等待、重复请求、退出期间激活、迟到就绪回调与清理失败。插件测试覆盖替换顺序、卸载、失败后恢复与重复清理。截图保存在被忽略的 `artifacts/startup.png`。

开发与测试可以用绝对路径 `LIMEA_USER_DATA_DIR` 隔离数据目录。发布模式忽略此变量，使用 Electron 的标准数据目录。自动测试只清理自己创建的临时目录。

空数据目录首次启动会先显示首次配置页。需要直接进入工作区的 Electron 用例同时设置 `LIMEA_SKIP_FIRST_LAUNCH=1`：没有首次配置标记的新目录直接记为已跳过，已有标记和已有安装的判定不受影响。发布模式同样忽略此变量。[首次启动配置](./first-launch-setup.md)

可选角色提示词文件的位置和加载规则见[角色提示词说明](../characters/character-prompts.md)。

单轮文本执行已迁入 `src/harness`，由后台注入模型驱动和运行仓储，聊天服务保留会话查询与历史组装。运行、取消、写入失败和关闭边界见[单轮运行内核](../harness/harness.md)，专项验证使用 `pnpm test:harness`。

## 首个只读工具

Read 复用现成 AI SDK 工具参数格式、Zod 校验和 Node.js 文件能力，执行生命周期归 Harness，SQLite 保存步骤及工具事实。使用输入框工作区按钮绑定目录；工具以无外框紧凑行呈现，公共外壳与展示注册表分别管理共性和工具差异，完整结果只在展开详情时按标识读取。首版文本范围及架构见[Read 工具说明](../workspace/read-tool.md)。

- `pnpm test:read-tools`：离线工具、真实临时数据库、三协议 SDK、迁移及进程中断恢复。
- `pnpm test:read-tools:electron`：真实桌面、本地三协议端点、工作区选择、卡片详情、刷新及重启。

这两组同时纳入 `pnpm test`；离线组还纳入 `pnpm test:harness`。新迁移只追加，不改历史 SQL 或摘要。

## 联网搜索与插件

- `pnpm test:web-search`：来源路由、原生 SDK 活动与引用、网络边界、持久化、取消及插件装卸。
- `pnpm test:web-search:electron`：构建后验证真实桌面设置、加密凭据、审批、来源详情与插件重启装载。

测试使用本地模拟端点，不调用外部搜索或模型账号。插件示例见 `examples/search-provider`，公开类型包见 `packages/plugin-api`；说明见 [联网搜索与来源插件](../plugins/search-plugins.md)。

## Ask（询问）工具

Ask 通过独立的问题服务持有内存等待点，数据库保存提问与答案事实；普通工具注册表、统一调度、主进程设置桥接和默认聊天界面共同接入，不通过审批授权来代替用户作答。接口、恢复与默认行为见 [Ask 工具说明](../harness/ask-tool.md)。

专项验证：`pnpm test:ask`、`pnpm test:ask:electron`。完整回归同时包含这两组用例。
