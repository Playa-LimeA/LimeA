# 首次启动配置

新安装首次启动时，主进程打开独立的引导窗口。用户完成或跳过后，主进程打开工作区主窗口，待实际显示再关闭引导窗口。[窗口设计与前端分工](./first-launch-window-design.md)

页面复用宿主注入的 `DesktopApi`（桌面服务接口）、翻译实例和现有的 `AppearanceSettingsProvider`（外观设置上下文）。表单草稿放在页面状态，持久化统一由桌面服务处理。[仓库规则](../../AGENTS.md) · [文档目录](../README.md) · [接口与校验](../../src/shared/contracts/first-launch.ts)

## 进入与退出首次配置

1. 主进程依据 `getFirstLaunchState()` 对应的持久状态分流。`pending` 只打开引导窗口，托盘打开、二次启动和系统激活均聚焦该窗口。`existing`、`completed` 或 `skipped` 直接打开主窗口。
2. 两个窗口加载同一份渲染入口，引导窗口地址带 `?surface=first-launch`。窗口无边框，固定约 960×640，按主屏可用区缩小并居中。引导窗支持最小化，主窗口的位置和最大化记录独立保存。[引导窗口实现](../../src/main/windows/first-launch-window.ts)
3. 完成和跳过分别调用 `completeFirstLaunch(input)` 和 `skipFirstLaunch()`。提交期间禁用重复操作。成功仍返回 `{ ok: true, value: { status, interfaceLanguage? } }`。主进程自动打开主窗口，等窗口实际显示后销毁引导窗口。渲染界面收到回执后等窗口交接即可。
4. 用户关闭引导窗口或按 `Alt+F4`（系统关窗快捷键）时直接退出应用，无需确认。完成标记尚未进入原子替换时关闭，状态保持 `pending`，重启继续引导。已经保存的终态继续有效，退出期间不会再打开主窗口。[启动状态与异步退出](./development.md#启动状态与异步退出)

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

| 用途           | 引导窗口接口                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| 首次配置       | `getFirstLaunchState()`、`chooseFirstLaunchAvatar()`、`completeFirstLaunch(input)`、`skipFirstLaunch()` |
| 资料和外观只读 | `getUserProfile()`、`getUserAvatar()`、`getAppearanceSettings()`                                        |
| 本地设置只读   | `getCommandSettings()`、`getCharacterMarketPreferences()`、`getModelSettings()`、`memory.getOverview()` |
| 就绪状态与语言 | `getStartupState()`、`onStartupStateChanged()`、`getSystemLanguage()`                                   |
| 引导窗口控制   | `getWindowState()`、`onWindowStateChanged()`、`minimizeWindow()`、`closeWindow()`                       |

启动状态同时通知两个窗口。窗口状态事件和控制仅作用于调用窗口。普通设置写入、强制刷新终端列表、记忆修改与导出、直接退出和最大化等仍由主窗口调用。表单通过首次配置提交保存，关闭按钮通过 `closeWindow()` 退出引导。[桌面服务接口](../../src/shared/contracts/app.ts)

使用个人资料、头像和外观的只读接口初始化表单。桌面宿主进入 `shell-ready`（宿主就绪）后，再读取 `getCommandSettings()` 的 `defaultPermissionMode`、`memory.getOverview()` 的 `settings` 和 `getCharacterMarketPreferences()` 的 `source`。使用 `getModelSettings()` 读取已配置模型。权限缺省时使用 `auto`，其他字段默认值见下表。

`getSystemLanguage(): Promise<InterfaceLanguage>` 读取系统语言。以 `zh` 开头的系统语言映射为 `zh-CN`，其他映射为 `en-US`。引导窗口没有已选语言偏好时，用这个值初始化翻译实例。读取有无已选偏好以及获取系统语言要在浏览器语言检测写入首个 `limea.language` 缓存之前完成。已有语言偏好和主窗口的语言恢复仍沿用当前翻译流程。[国际化约定](./i18n.md)

### 引导界面

引导界面位于 `src/ui/default/features/first-launch/`，由 `FirstLaunchWizard`（首次配置引导）管理步骤和提交。[引导界面](../../src/ui/default/features/first-launch/first-launch-wizard.tsx)

- 引导以车窗旅程为隐喻。首屏是圆角车窗框里的插图，下方的铁轨进度停在「出发」站，再下方是 LimeA 标志、当前界面语言的标语和另一种语言的标语。右下角为「跳过」和「配置基础项」。
- 配置分为关于你、界面、工作方式和记忆四站。每一站顶部左侧是车窗小景，同一张插图按站点平移；右侧是铁轨进度，已经过的站点亮起。
- 首屏入场时车窗先亮起，铁轨、标志、标语和操作栏依次浮现，插图缓慢平移。系统开启减少动态效果时不播放动画。每步底部有「跳过」「上一步」「下一步」，最后一步为「完成」。
- 表单草稿只保存在页面状态，切换步骤不保存；选图只暂存。只有「完成」和「跳过」调用提交接口。尚未读到当前值的字段禁用，提交时省略。
- 权限、商店下载源和记忆在宿主就绪后读取。后台启动失败或退出时这些字段保持禁用，用户仍可完成其余字段或跳过。没有已配置模型时，记忆开关禁用并提示之后在设置中开启。
- 提交失败按错误码回到对应步骤：头像失效回到「关于你」，记忆模型失效或版本冲突回到「记忆」，其他错误留在当前步骤并在操作栏提示。
- 在「界面」步骤切换界面语言会立即应用到引导窗口，完成时随提交保存；跳过时保留已切换的语言偏好。
- 提交成功后页面保持禁用并提示正在打开工作区，等待主进程切换窗口。
- 引导窗口不装载背景插件层和工具展示插件，它们依赖的插件接口不对引导窗口开放。

横幅插图为 `src/ui/default/assets/first-launch/twilight-train.webp`，随应用打包，不联网加载。

## 提交字段

提交字段可省略，未提交的值沿用当前设置。文本去掉首尾空白后判定长度，空字符串可清除文本。回复语言属于个人资料，独立于界面语言。[个人资料与记忆](../conversation/memory.md#范围与人工修改)

| 字段                          | 合法值或规则                                                            | 新安装默认值  |
| ----------------------------- | ----------------------------------------------------------------------- | ------------- |
| `profile.nickname`            | 昵称，最多 64 个字符                                                    | 空            |
| `profile.callPreference`      | 偏好称呼，最多 128 个字符                                               | 空            |
| `profile.gender`              | `unspecified`（未指定）、`male`（男）、`female`（女）                   | `unspecified` |
| `profile.replyLanguage`       | `auto`（跟随对话）、`zh-CN`（简体中文）、`en-US`（英语）                | `auto`        |
| `interfaceLanguage`           | `zh-CN`（简体中文）、`en-US`（英语）                                    | 当前界面语言  |
| `appearance.processDensity`   | `compact`（精简）、`standard`（标准）、`detailed`（详细）               | `standard`    |
| `appearance.processAnimation` | `grid`（九宫格）、`mobius`（莫比乌斯环）、`ring`（圆环）                | `grid`        |
| `permissionMode`              | `request`（请求审批）、`auto`（自动审批）、`full`（完全访问）           | `auto`        |
| `marketSource`                | `github`（GitHub 代码托管源）、`gitcode`（GitCode 国内镜像）            | `github`      |
| `avatar`                      | `{ action: 'use', token }` 保存所选头像，`{ action: 'clear' }` 清除头像 | 无头像        |
| `memory`                      | `{ enabled: false }` 关闭，或 `{ enabled: true, modelSelection }` 开启  | 关闭          |

首次启动与外观设置共用过程展示选项。首次启动从外观设置读取当前值，缺少档位时默认使用标准。[过程展示中间档](../chat/process-progress-design.md#首次启动与默认档位)

新建工作会话读取默认权限档位，已有工作会话保留自身档位。权限档位选项和说明沿用常规设置，保留完全访问的显式选择。[工作区与会话绑定](../workspace/workspaces.md#7-权限档位)

商店下载源复用「设置 → 常规」里的 `settings.marketSource` 和 `settings.marketSource_*` 翻译键。初始值取 `(await services.getCharacterMarketPreferences()).source`。保存选择本身无需联网，后续角色商店、插件市场和职位模板下载按所选来源发出请求。[角色商店](../characters/character-market.md) · [插件市场](../plugins/plugin-market.md)

下面的请求示例为界面使用英语、回复使用简体中文，选择国内商店源并保持记忆关闭。若用户选择了头像，可一并传入 `avatar: { action: 'use', token: avatarToken }`。

```ts
const result = await services.completeFirstLaunch({
  interfaceLanguage: 'en-US',
  profile: { nickname: '小林', callPreference: '林同学', replyLanguage: 'zh-CN' },
  appearance: { processDensity: 'standard', processAnimation: 'ring' },
  permissionMode: 'request',
  marketSource: 'gitcode',
  memory: { enabled: false },
});
```

`result.ok` 为 `true` 时等待主进程切换窗口，否则展示保存错误。开启记忆时，把用户选定的整理模型随 `memory.modelSelection` 传回。

## 界面语言

用户显式选择界面语言时，将它作为顶层 `interfaceLanguage` 字段提交。主进程将该值随完成标记原子保存，`getFirstLaunchState()` 和成功回执均可读到它。省略该字段、跳过或沿用已有安装时，继续使用当前界面语言偏好。

渲染宿主启动时，以及通过注入的桌面服务成功完成首次配置后，会尝试用 i18next（国际化库）将首选界面语言导入 `localStorage`（浏览器本地键值存储）的 `limea.language`。确认缓存更新后，在同一存储标记已导入。之后使用语言菜单做出的选择按原流程恢复。缓存导入失败时，已完成的提交仍然有效，后续加载可以再次尝试。原生菜单和启动错误继续使用系统语言。[国际化约定](./i18n.md)

## 头像与记忆

`chooseFirstLaunchAvatar()` 打开系统图片选择器，父窗口为发送请求的窗口。`selected`（已选择）返回 `avatarUrl` 和 `avatarToken`，前者用于预览，后者作为提交中 `avatar.token` 的值。`canceled`（取消）保留当前草稿。`too-large`（图片过大）和 `unsupported`（图片无法使用）可提示重新选择。成功选图会替换上一份草稿，重载窗口或重启后须重新选择。`getUserAvatar()` 读取已保存头像，选中草稿后仍返回当前已保存的值。

开启记忆须从 `getModelSettings().profiles` 选取已配置模型，以 `{ profileId, offeringId }` 传入 `modelSelection`。无可选模型时可以保持记忆关闭并完成首次配置，之后在「设置 → 记忆」开启。模型缺失或连接配置无效时，提交会返回 `memory-connection-changed`。界面可刷新模型列表，提示改选可用的整理模型或保持关闭。记忆设置沿用现有范围配置和模型校验规则。[有界记忆](../conversation/memory.md)

## 错误与重试

`completeFirstLaunch()` 和 `skipFirstLaunch()` 遇到业务错误时返回 `{ ok: false, code }`。常见错误如下。

| 错误码                            | 界面处理                                   |
| --------------------------------- | ------------------------------------------ |
| `first-launch-invalid-input`      | 检查草稿字段并保留表单。                   |
| `first-launch-avatar-expired`     | 提示重新选择头像。                         |
| `memory-connection-changed`       | 刷新可用模型并提示重新选择。               |
| `memory-version-conflict`         | 重新读取当前记忆设置。                     |
| `first-launch-busy`               | 等待当前操作完成后读取状态。               |
| `first-launch-closed`             | 宿主正在退出。                             |
| `first-launch-request-expired`    | 当前页面请求已失效，从新页面重新读取状态。 |
| `first-launch-state-write-failed` | 提示保存状态失败并保留重试。               |
| `first-launch-save-failed`        | 提示保存失败，重新读取设置后可重试。       |
| `backend-request-failed`          | 后台保存失败，保留表单并允许重试。         |

首次配置依次保存记忆、个人资料、外观、头像、商店下载源和默认权限，最后写入完成标记。显式选择的界面语言与完成标记一起写入。校验失败不会开始写入。后续存储错误可能留下已保存的项目，首次配置仍处于 `pending`。重新读取当前设置，保留用户尚未保存的选择，允许再次提交。重试时，已开启记忆且模型仍与当前配置一致的情况下会复用已保存设置。跳过只结束首次配置流程，已保存的项目继续生效。完成或跳过后重复调用提交接口会返回原状态，已有安装也始终返回 `existing`。

## 验收

`pnpm test:first-launch` 运行状态机与表单草稿的单元测试。独立引导窗口的 Electron（桌面运行时）用例覆盖窗口分流、权限、窗口交接与退出。`tests/first-launch-electron.test.ts` 覆盖桌面接口、重启持久化、引导界面的跳过与分步完成，以及失效记忆模型回到记忆步骤的提示。下列交互为验收范围。

```sh
pnpm test:first-launch
pnpm build
node --test --test-concurrency=1 tests/first-launch-electron.test.ts tests/first-launch-window-electron.test.ts
```

- 用空的测试用户目录启动，等待首启状态后显示配置页。关闭应用再启动，仍显示配置页。用已有用户目录启动时，直接进入工作区。
- 使用独立的测试用户目录分别完成和跳过。两种操作都应直接进入工作区，重启后不再显示配置页。提交失败时留在配置页，按错误码给出相应反馈并允许重试。
- 选图只更新预览，取消选图保留当前草稿。完成后检查个人头像、昵称和称呼。检查工作区的过程展示、活动动画和新会话的默认权限与提交值一致。
- 过程展示默认选中标准。确认首次启动与外观设置的选项一致，完成设置后能从外观设置读回所选档位。
- 没有已配置的整理模型时，用户仍可保持记忆关闭并完成。配置有效模型后确认显式开启可以保存，选择已失效的模型时提示重新选择。
- 选择 `gitcode` 后完成，在常规设置中确认下载源，重启后继续保留。通过常规设置改回 `github` 后重启，确认较新的选择生效。
- 选择与当前不同的界面语言，与回复语言分别检查。完成后界面立即切换，重启仍使用该语言。随后在菜单中切换语言并重启，确认菜单中的新选择生效。
