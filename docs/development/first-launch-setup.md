# 首次启动配置

新安装首次启动时，主进程打开独立的引导窗口。完成配置后，引导窗口显示「基础项已配置完成」，提示用户添加模型后即可和角色聊天。用户点击「进入工作区」或在配置过程中点击「跳过」时，主进程先显示工作区，再关闭引导窗口。[窗口设计与前端分工](./first-launch-window-design.md)

页面复用宿主注入的 `DesktopApi`（桌面服务接口）、翻译实例和现有的 `AppearanceSettingsProvider`（外观设置上下文）。表单草稿放在页面状态，持久化统一由桌面服务处理。[仓库规则](../../AGENTS.md) · [文档目录](../README.md) · [接口与校验](../../src/shared/contracts/first-launch.ts)

## 进入与退出首次配置

1. 应用启动时按 `getFirstLaunchState()` 对应的持久状态分流。`pending` 打开引导窗口，`existing`、`completed` 或 `skipped` 打开主窗口。引导过程中和「抵达」页停留期间，托盘打开、二次启动和系统激活均聚焦当前引导窗口。
2. 两个窗口加载同一份渲染入口，引导窗口地址带 `?surface=first-launch`。窗口无边框，固定约 960×640，按主屏可用区缩小并居中。引导窗支持最小化，主窗口的位置和最大化记录独立保存。[引导窗口实现](../../src/main/windows/first-launch-window.ts)
3. 「工作方式」页的「完成」调用 `completeFirstLaunch(input, true)`，持久化设置和 `completed` 标记后返回 `{ ok: true, value: { status, interfaceLanguage? } }`。渲染界面收到成功回执后显示「抵达」页，重载引导窗口时从 `completed` 恢复该页。
4. 「进入工作区」调用 `enterFirstLaunchWorkspace(): Promise<void>` 请求交接。主进程等主窗口实际显示后销毁引导窗口。`completeFirstLaunch(input)` 单参数调用和 `skipFirstLaunch()` 成功后自动开始同样的交接。
5. 用户关闭引导窗口或按 `Alt+F4`（系统关窗快捷键）时直接退出应用。完成标记尚未进入原子替换时关闭，状态保持 `pending`，重启继续引导。在「抵达」页关闭应用时，已保存的 `completed` 状态继续有效，重启直接进入工作区。[启动状态与异步退出](./development.md#启动状态与异步退出)

| 状态        | 含义                           |
| ----------- | ------------------------------ |
| `pending`   | 等待用户完成或跳过首次配置。   |
| `existing`  | 已有本机安装，直接进入工作区。 |
| `completed` | 用户已完成首次配置。           |
| `skipped`   | 用户已跳过首次配置。           |

主进程在创建窗口和初始化 SQLite（嵌入式关系数据库）前读取 `userData/settings/first-launch.json`。无标记时，若已有 `storage/limea.sqlite` 或 `settings/` 下的 `user-profile.json`、`avatar.png`、`appearance.json`、`model-profile.json`，返回 `existing` 并沿用已有设置。新用户先持久化 `pending`，所以即使数据库随后创建，退出再打开仍会显示首次配置页。完成和跳过都持久保存，重启后生效。已有标记读失败或格式无法识别时走应用的启动错误处理。

开发和自动测试可设置 `LIMEA_SKIP_FIRST_LAUNCH=1`，使空数据目录直接记录 `skipped` 并打开主窗口。已有首启状态优先，发布版忽略该变量。[开发说明](./development.md)

## 前端接入

在 `src/ui/default/index.tsx` 按入口 URL（页面地址）的 `surface` 参数挂载页面。`first-launch` 挂载引导界面，其他情况直接挂载 `WorkspacePage`（工作区页面）。弹出主窗口和销毁引导窗口由主进程处理。两个入口共用现有外观和翻译上下文。背景插件和工具展示插件应留在主窗口入口，它们依赖的插件通道超出引导窗口的可调用范围。[默认界面入口](../../src/ui/default/index.tsx)

引导窗口主框架可调用以下接口。子框架与其他窗口的访问仍按宿主入口校验。

| 用途           | 引导窗口接口                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 首次配置       | `getFirstLaunchState()`、`chooseFirstLaunchAvatar()`、`completeFirstLaunch(input, deferHandoff?)`、`skipFirstLaunch()` |
| 进入工作区     | `enterFirstLaunchWorkspace()`，仅接受首启状态为 `completed` 时的引导窗口请求                                           |
| 资料和外观只读 | `getUserProfile()`、`getUserAvatar()`、`getAppearanceSettings()`                                                       |
| 本地设置只读   | `getCommandSettings()`、`getCharacterMarketPreferences()`、`getModelSettings()`、`memory.getOverview()`                |
| 就绪状态与语言 | `getStartupState()`、`onStartupStateChanged()`、`getSystemLanguage()`                                                  |
| 引导窗口控制   | `getWindowState()`、`onWindowStateChanged()`、`minimizeWindow()`、`closeWindow()`                                      |

启动状态同时通知两个窗口。窗口状态事件和控制仅作用于调用窗口。普通设置写入、强制刷新终端列表、记忆修改与导出、直接退出和最大化等仍由主窗口调用。表单通过首次配置提交保存，关闭按钮通过 `closeWindow()` 退出引导。[桌面服务接口](../../src/shared/contracts/app.ts)

使用个人资料、头像和外观的只读接口初始化表单。桌面宿主进入 `shell-ready`（宿主就绪）后，再读取 `getCommandSettings()` 的 `defaultPermissionMode` 和 `getCharacterMarketPreferences()` 的 `source`。权限缺省时使用 `auto`，其他字段默认值见下表。`getModelSettings()` 和 `memory.getOverview()` 供旧调用兼容，当前引导页面只提示用户进入工作区后配置模型。

`getSystemLanguage(): Promise<InterfaceLanguage>` 读取系统语言。以 `zh` 开头的系统语言映射为 `zh-CN`，其他映射为 `en-US`。引导窗口没有已选语言偏好时，用这个值初始化翻译实例。读取有无已选偏好以及获取系统语言要在浏览器语言检测写入首个 `limea.language` 缓存之前完成。已有语言偏好和主窗口的语言恢复仍沿用当前翻译流程。[国际化约定](./i18n.md)

### 引导界面

引导界面位于 `src/ui/default/features/first-launch/`，由 `FirstLaunchWizard`（首次配置引导）管理步骤和提交。[引导界面](../../src/ui/default/features/first-launch/first-launch-wizard.tsx)

- 引导以车窗旅程为隐喻。首屏是圆角车窗框里的插图，下方的铁轨进度停在「出发」站，再下方是 LimeA 标志、当前界面语言的标语和另一种语言的标语。右下角为「跳过」和「配置基础项」。
- 三个配置步骤为「关于你」「界面」和「工作方式」，最后一站为「抵达」。配置步骤顶部左侧是车窗小景，右侧用铁轨进度标明当前站和已完成的站点。
- 首屏入场时车窗先亮起，铁轨、标志、标语和操作栏依次浮现，插图缓慢平移。系统开启减少动态效果时停用这些动画。配置页提供「跳过」「上一步」和「下一步」，「工作方式」用「完成」提交配置。
- 表单草稿保存在页面状态，跨步骤往返时保留。选图先暂存。尚未读到当前值的字段禁用，提交时省略。权限和商店下载源在宿主就绪后读取，后台不可用时仍可完成其余字段或跳过。
- 「界面」的主题色复用「设置 → 外观」中的六个预设色板。选色后在引导窗口即时预览按钮、选中态和输入框等外观，完成时仅提交显式选择的 `appearance.accentColorId`，跳过则丢弃主题色草稿。已有手账主题时隐藏色板并保留原重点色，过程展示仍可调整。
- 在「界面」步骤切换界面语言会立即应用到引导窗口，完成时随提交保存，跳过时保留已切换的语言偏好。
- 提交失败时保留草稿，头像失效时返回「关于你」重新选择，其他错误在当前步骤的操作栏提示并允许重试。
- 「抵达」页显示「基础项已配置完成」，提示在「设置 → 模型设置」添加模型后与角色聊天，并提供「进入工作区」按钮。

横幅与个人资料相册共用「狼人杀之夜」插图（`src/ui/default/assets/profile-covers/02-blackout.webp`），随应用打包，不联网加载。

## 提交字段

提交字段可省略，未提交的值沿用当前设置。文本去掉首尾空白后判定长度，空字符串可清除文本。回复语言属于个人资料，独立于界面语言。[个人资料与记忆](../conversation/memory.md#范围与人工修改)

| 字段                          | 合法值或规则                                                                                                   | 新安装默认值  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------- |
| `profile.nickname`            | 昵称，最多 64 个字符                                                                                           | 空            |
| `profile.callPreference`      | 偏好称呼，最多 128 个字符                                                                                      | 空            |
| `profile.gender`              | `unspecified`（未指定）、`male`（男）、`female`（女）                                                          | `unspecified` |
| `profile.replyLanguage`       | `auto`（跟随对话）、`zh-CN`（简体中文）、`en-US`（英语）                                                       | `auto`        |
| `interfaceLanguage`           | `zh-CN`（简体中文）、`en-US`（英语）                                                                           | 当前界面语言  |
| `appearance.accentColorId`    | `lime`（青柠绿）、`indigo`（冷紫蓝）、`azure`（天青蓝）、`amber`（琥珀橙）、`rose`（玫瑰红）、`mint`（薄荷青） | `lime`        |
| `appearance.processDensity`   | `compact`（精简）、`standard`（标准）、`detailed`（详细）                                                      | `standard`    |
| `appearance.processAnimation` | `grid`（九宫格）、`mobius`（莫比乌斯环）、`ring`（圆环）                                                       | `grid`        |
| `permissionMode`              | `request`（请求审批）、`auto`（自动审批）、`full`（完全访问）                                                  | `auto`        |
| `marketSource`                | `github`（GitHub 代码托管源）、`gitcode`（GitCode 国内镜像）                                                   | `github`      |
| `avatar`                      | `{ action: 'use', token }` 保存所选头像，`{ action: 'clear' }` 清除头像                                        | 无头像        |
| `memory`（旧调用兼容）        | `{ enabled: false }` 关闭，或 `{ enabled: true, modelSelection }` 开启                                         | 关闭          |

首次启动与外观设置共用过程展示选项。首次启动从外观设置读取当前值，缺少档位时默认使用标准。[过程展示中间档](../chat/process-progress-design.md#首次启动与默认档位)

新建工作会话读取默认权限档位，已有工作会话保留自身档位。权限档位选项和说明沿用常规设置，保留完全访问的显式选择。[工作区与会话绑定](../workspace/workspaces.md#7-权限档位)

商店下载源复用「设置 → 常规」里的 `settings.marketSource` 和 `settings.marketSource_*` 翻译键。初始值取 `(await services.getCharacterMarketPreferences()).source`。保存选择本身无需联网，后续角色商店、插件市场和职位模板下载按所选来源发出请求。[角色商店](../characters/character-market.md) · [插件市场](../plugins/plugin-market.md)

下面的请求示例为界面使用英语、回复使用简体中文，并选择玫瑰红和国内商店源。若用户选择了头像，可一并传入 `avatar: { action: 'use', token: avatarToken }`。

```ts
const result = await services.completeFirstLaunch(
  {
    interfaceLanguage: 'en-US',
    profile: { nickname: '小林', callPreference: '林同学', replyLanguage: 'zh-CN' },
    appearance: { accentColorId: 'rose', processDensity: 'standard', processAnimation: 'ring' },
    permissionMode: 'request',
    marketSource: 'gitcode',
  },
  true,
);
```

`result.ok` 为 `true` 时显示「抵达」页，按下「进入工作区」时再调用 `services.enterFirstLaunchWorkspace()`。保存失败时显示错误并提供重试。

## 界面语言

用户显式选择界面语言时，将它作为顶层 `interfaceLanguage` 字段提交。主进程将该值随完成标记原子保存，`getFirstLaunchState()` 和成功回执均可读到它。省略该字段、跳过或沿用已有安装时，继续使用当前界面语言偏好。

渲染宿主启动时，以及通过注入的桌面服务成功完成首次配置后，会尝试用 i18next（国际化库）将首选界面语言导入 `localStorage`（浏览器本地键值存储）的 `limea.language`。确认缓存更新后，在同一存储标记已导入。之后使用语言菜单做出的选择按原流程恢复。缓存导入失败时，已完成的提交仍然有效，后续加载可以再次尝试。原生菜单和启动错误继续使用系统语言。[国际化约定](./i18n.md)

## 头像与记忆兼容

`chooseFirstLaunchAvatar()` 打开系统图片选择器，父窗口为发送请求的窗口。`selected`（已选择）返回 `avatarUrl` 和 `avatarToken`，前者用于预览，后者作为提交中 `avatar.token` 的值。`canceled`（取消）保留当前草稿。`too-large`（图片过大）和 `unsupported`（图片无法使用）可提示重新选择。成功选图会替换上一份草稿，重载窗口或重启后须重新选择。`getUserAvatar()` 读取已保存头像，选中草稿后仍返回当前已保存的值。

用户可在工作区的「设置 → 记忆」中配置记忆和整理模型。引导提交省略 `memory`，记忆设置因此沿用其当前值。桌面接口仍接受旧调用传入的 `memory` 可选字段。旧调用开启记忆时，以 `{ profileId, offeringId }` 传入 `modelSelection`，由宿主校验模型与连接。[有界记忆](../conversation/memory.md)

## 错误与重试

`completeFirstLaunch()` 和 `skipFirstLaunch()` 遇到业务错误时返回 `{ ok: false, code }`。常见错误如下。

| 错误码                            | 界面处理                                           |
| --------------------------------- | -------------------------------------------------- |
| `first-launch-invalid-input`      | 检查草稿字段并保留表单。                           |
| `first-launch-avatar-expired`     | 提示重新选择头像。                                 |
| `memory-connection-changed`       | 旧调用传入 `memory` 时刷新可用模型并提示重新选择。 |
| `memory-version-conflict`         | 旧调用传入 `memory` 时重新读取当前记忆设置。       |
| `first-launch-busy`               | 等待当前操作完成后读取状态。                       |
| `first-launch-closed`             | 宿主正在退出。                                     |
| `first-launch-request-expired`    | 当前页面请求已失效，从新页面重新读取状态。         |
| `first-launch-state-write-failed` | 提示保存状态失败并保留重试。                       |
| `first-launch-save-failed`        | 提示保存失败，重新读取设置后可重试。               |
| `backend-request-failed`          | 后台保存失败，保留表单并允许重试。                 |

首次配置先校验输入，再依次保存已提交的个人资料、外观、头像、商店下载源和默认权限。旧调用传入的记忆设置在这些字段之前保存。显式选择的界面语言与最后的完成标记一起写入。后续存储错误可能留下已保存的项目，首次配置仍处于 `pending`。重新读取当前设置时保留用户尚未保存的选择，允许再次提交。跳过只写入 `skipped` 标记，先前保存的项目继续生效。完成或跳过后重复调用提交接口会返回原状态，已有安装始终返回 `existing`。

## 验收

`pnpm test:first-launch` 运行状态机与表单草稿的单元测试。独立引导窗口的 Electron（桌面运行时）用例覆盖窗口分流、权限、窗口交接与退出。`tests/first-launch-electron.test.ts` 覆盖旧桌面接口的兼容、主题色预览与持久化、跳过和「抵达」页交接。下列交互为验收范围。

```sh
pnpm test:first-launch
pnpm build
node --test --test-concurrency=1 tests/first-launch-electron.test.ts tests/first-launch-window-electron.test.ts
```

- 用空的测试用户目录启动，等待首启状态后显示配置页。关闭应用再启动，仍显示配置页。用已有用户目录启动时，直接进入工作区。
- 在独立的测试用户目录中完成配置，确认只有引导窗口且「抵达」页已显示。重载窗口后仍显示该页，点击「进入工作区」才打开主窗口。另测在「抵达」页退出并重启，确认直接打开主窗口。提交失败时留在引导窗口，按错误码给出反馈并允许重试。
- 选图只更新预览，取消选图保留当前草稿。完成后检查个人头像、昵称和称呼。检查工作区的过程展示、活动动画和新会话的默认权限与提交值一致。
- 过程展示默认选中标准。确认首次启动与外观设置的选项一致，完成设置后能从外观设置读回所选档位。
- 在「界面」页核对六个预设，选色后检查实时预览和步骤往返时的草稿。完成后检查工作区和重启后的主题色。另用空目录选色后跳过，确认工作区继续使用默认色。
- 使用未配置模型的新目录完成引导，确认「抵达」页提示添加模型。使用旧接口单独验证兼容的记忆字段和自动窗口交接。
- 选择 `gitcode` 后完成，在常规设置中确认下载源，重启后继续保留。通过常规设置改回 `github` 后重启，确认较新的选择生效。
- 选择与当前不同的界面语言，与回复语言分别检查。完成后界面立即切换，重启仍使用该语言。随后在菜单中切换语言并重启，确认菜单中的新选择生效。
