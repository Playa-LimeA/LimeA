# 首次启动配置前端交接

交付分支为 `fix/first-launch-setup`。首次配置桌面服务已实现，默认界面的首次配置页待接入。在 `src/ui/default/index.tsx` 的宿主挂载点接入，等首次配置状态明确后，再决定挂载配置页或 `WorkspacePage`（工作区页面）。[默认界面入口](../../src/ui/default/index.tsx)

开工前阅读仓库规则和开发文档。页面复用宿主注入的 `DesktopApi`（桌面服务接口）、翻译实例和现有的 `AppearanceSettingsProvider`（外观设置上下文）。表单草稿放在页面状态，持久化统一由桌面服务处理。[仓库规则](../../AGENTS.md) · [文档目录](../README.md) · [接口与校验](../../src/shared/contracts/first-launch.ts)

## 进入与退出首次配置

1. 挂载工作区前调用 `getFirstLaunchState()`。返回 `pending` 时显示首次配置页，返回 `existing`、`completed` 或 `skipped` 时进入工作区。读取失败时保留加载错误和重试入口。
2. 使用 `getUserProfile()`、`getUserAvatar()` 和 `getAppearanceSettings()` 初始化资料、头像和外观。界面语言的默认选项取当前翻译实例的 `resolvedLanguage`（已解析的界面语言）。桌面宿主进入 `shell-ready`（宿主就绪）后，使用 `getCommandSettings()` 的 `defaultPermissionMode`、`memory.getOverview()` 的 `settings` 和 `getCharacterMarketPreferences()` 的 `source` 初始化权限、记忆与商店下载源。使用 `getModelSettings()` 获取已配置模型。权限字段缺省时使用 `auto`。启动状态可通过 `getStartupState()` 读取，并用 `onStartupStateChanged()` 订阅。[启动状态与异步退出](./development.md#启动状态与异步退出)
3. 点击完成时调用 `completeFirstLaunch(input)`，点击跳过时调用 `skipFirstLaunch()`。提交期间禁用重复操作。成功返回 `{ ok: true, value: { status, interfaceLanguage? } }`，收到后挂载工作区并读取已保存设置。如果界面结构已经挂载外观状态或工作区，则刷新对应状态，使头像、外观和新会话默认权限立即反映本次配置。

| 状态        | 含义                           |
| ----------- | ------------------------------ |
| `pending`   | 等待用户完成或跳过首次配置。   |
| `existing`  | 已有本机安装，直接进入工作区。 |
| `completed` | 用户已完成首次配置。           |
| `skipped`   | 用户已跳过首次配置。           |

主进程在创建窗口和初始化 SQLite（嵌入式关系数据库）前读取 `userData/settings/first-launch.json`。无标记时，若已有 `storage/limea.sqlite` 或 `settings/` 下的 `user-profile.json`、`avatar.png`、`appearance.json`、`model-profile.json`，返回 `existing` 并沿用已有设置。新用户先持久化 `pending`，所以即使数据库随后创建，退出再打开仍会显示首次配置页。完成和跳过都持久保存，重启后生效。已有标记读失败或格式无法识别时走应用的启动错误处理。

## 提交字段

提交字段可省略，未提交的值沿用当前设置。文本去掉首尾空白后判定长度，空字符串可清除文本。回复语言属于个人资料，独立于界面语言。[个人资料与记忆](../conversation/memory.md#范围与人工修改)

| 字段                          | 合法值或规则                                                            | 新安装默认值  |
| ----------------------------- | ----------------------------------------------------------------------- | ------------- |
| `profile.nickname`            | 昵称，最多 64 个字符                                                    | 空            |
| `profile.callPreference`      | 偏好称呼，最多 128 个字符                                               | 空            |
| `profile.gender`              | `unspecified`（未指定）、`male`（男）、`female`（女）                   | `unspecified` |
| `profile.replyLanguage`       | `auto`（跟随对话）、`zh-CN`（简体中文）、`en-US`（英语）                | `auto`        |
| `interfaceLanguage`           | `zh-CN`（简体中文）、`en-US`（英语）                                    | 当前界面语言  |
| `appearance.processDensity`   | `compact`（精简）、`detailed`（详细）                                   | `compact`     |
| `appearance.processAnimation` | `grid`（九宫格）、`mobius`（莫比乌斯环）、`ring`（圆环）                | `grid`        |
| `permissionMode`              | `request`（请求审批）、`auto`（自动审批）、`full`（完全访问）           | `auto`        |
| `marketSource`                | `github`（GitHub 代码托管源）、`gitcode`（GitCode 国内镜像）            | `github`      |
| `avatar`                      | `{ action: 'use', token }` 保存所选头像，`{ action: 'clear' }` 清除头像 | 无头像        |
| `memory`                      | `{ enabled: false }` 关闭，或 `{ enabled: true, modelSelection }` 开启  | 关闭          |

新建工作会话读取这个默认档位，已有工作会话保留自身档位。档位选项和说明沿用常规设置，保留完全访问的显式选择。[工作区与会话绑定](../workspace/workspaces.md#7-权限档位)

商店下载源复用「设置 → 常规」里的 `settings.marketSource` 和 `settings.marketSource_*` 翻译键。初始值取 `(await services.getCharacterMarketPreferences()).source`。保存选择本身无需联网，后续角色商店、插件市场和职位模板下载按所选来源发出请求。[角色商店](../characters/character-market.md) · [插件市场](../plugins/plugin-market.md)

下面的请求示例为界面使用英语、回复使用简体中文，选择国内商店源并保持记忆关闭。若用户选择了头像，可一并传入 `avatar: { action: 'use', token: avatarToken }`。

```ts
const result = await services.completeFirstLaunch({
  interfaceLanguage: 'en-US',
  profile: { nickname: '小林', callPreference: '林同学', replyLanguage: 'zh-CN' },
  appearance: { processDensity: 'compact', processAnimation: 'ring' },
  permissionMode: 'request',
  marketSource: 'gitcode',
  memory: { enabled: false },
});
```

根据 `result.ok` 决定进入工作区或展示保存错误。正常开启记忆时，把用户选定的整理模型随 `memory.modelSelection` 传回。

## 界面语言

用户显式选择界面语言时，将它作为顶层 `interfaceLanguage` 字段提交。主进程将该值随完成标记原子保存，`getFirstLaunchState()` 和成功回执均可读到它。省略该字段、跳过或沿用已有安装时，继续使用当前界面语言偏好。

渲染宿主启动时，以及通过注入的桌面服务成功完成首次配置后，会尝试用 i18next（国际化库）将首选界面语言导入 `localStorage`（浏览器本地键值存储）的 `limea.language`。确认缓存更新后，在同一存储标记已导入。之后使用语言菜单做出的选择按原流程恢复。缓存导入失败时，已完成的提交仍然有效，后续加载可以再次尝试。原生菜单和启动错误继续使用系统语言。[国际化约定](./i18n.md)

## 头像与记忆

`chooseFirstLaunchAvatar()` 打开系统图片选择器。`selected`（已选择）返回 `avatarUrl` 和 `avatarToken`，前者用于预览，后者作为提交中 `avatar.token` 的值。`canceled`（取消）保留当前草稿。`too-large`（图片过大）和 `unsupported`（图片无法使用）可提示重新选择。成功选图会替换上一份草稿，重载窗口或重启后须重新选择。`getUserAvatar()` 读取已保存头像，选中草稿后仍返回当前已保存的值。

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

先构建，再运行首次配置的 Electron（桌面运行时）用例。该用例覆盖真实桌面接口和重启持久化，页面接入后再核对下列交互。

```sh
pnpm build
node --test tests/first-launch-electron.test.ts
```

- 用空的测试用户目录启动，等待首启状态后显示配置页。关闭应用再启动，仍显示配置页。用已有用户目录启动时，直接进入工作区。
- 使用独立的测试用户目录分别完成和跳过。两种操作都应直接进入工作区，重启后不再显示配置页。提交失败时留在配置页，按错误码给出相应反馈并允许重试。
- 选图只更新预览，取消选图保留当前草稿。完成后检查个人头像、昵称和称呼。检查工作区的过程展示、活动动画和新会话的默认权限与提交值一致。
- 没有已配置的整理模型时，用户仍可保持记忆关闭并完成。配置有效模型后确认显式开启可以保存，选择已失效的模型时提示重新选择。
- 选择 `gitcode` 后完成，在常规设置中确认下载源，重启后继续保留。通过常规设置改回 `github` 后重启，确认较新的选择生效。
- 选择与当前不同的界面语言，与回复语言分别检查。完成后界面立即切换，重启仍使用该语言。随后在菜单中切换语言并重启，确认菜单中的新选择生效。
