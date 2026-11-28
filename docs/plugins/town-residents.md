# 陪伴小镇住客入住设计说明

陪伴小镇（`chat.town`）支持用户在设置中选择多位本地角色卡入住小镇。入住后，角色在小镇按日程活动，并在普通 Chat（聊天模式）中获得小镇状态提示与聊天工具。本文以当前实现为准，说明界面行为、职责划分、授权边界、入住代次校验、失败路径与验证现状。[工作区插件](./workspace-plugins.md) · [插件托管数据库](./plugin-storage.md)

## 用户会看到什么

### 入住与退住

- 入口位于「设置 → 插件 → 陪伴小镇」详情页。该功能需要 LimeA 0.1.1 或更新的 0.x 版本。
- 仅当插件标识为 `chat.town`、状态为已启用（`active`）且声明 `character:town-residents` 权限时，详情页才显示「入住角色」区块。
- 列表展示本地角色库中的可用角色，自动排除「空白助手」。支持按角色名搜索（不区分大小写）。角色库为空或无搜索结果时显示对应提示。
- 用户通过复选框多选或取消勾选角色。名单有改动时，「保存入住名单」按钮才可点击；保存中禁用按钮，保存成功后提示「入住名单已保存。」。取消勾选并保存即完成退住。
- 在 Chat 右侧工作区打开独立标签 `chat.town.map` 时，用户仅浏览小镇画面与住客活动，不在此处编辑入住名单。

### 同场住客与头像

- 声明 `character:avatar` 时，可见的 `chat.town.map` 标签通过 `onCharacterChange` 接收当前会话绑定版本（或草稿所选）角色的姓名与头像；隐藏标签暂停推送，再次可见时下发最新资料。
- 同时声明 `character:town-state` 时，上述快照附带当前角色的稳定标识 `characterId`（空白角色为 `null`）。切换角色身份时，宿主撤销旧面板实例并重新挂载。
- 陪伴小镇 0.2.3 额外声明 `character:town-resident-avatars`（且已同时具备前三项权限）时，标签在可见期间读取场景快照 `read-town-window`，宿主只在渲染层为快照 `occupants` 中的同场住客补充本地角色卡头像。当前聊天角色沿用会话绑定版本，未设置头像的住客由插件以姓名首字显示。

### 聊天提示与工具

- 普通 Chat 中，宿主按本轮绑定角色读取小镇快照。系统提示向模型说明角色在 LimeA 小镇的日常规则；运行时状态消息以用户消息形式附在请求末尾，包含地点（含具体区域或斑马线）、动作、阶段（已暂停、在路上、已到达）以及在路上的目的地。
- 普通 Chat 为已入住角色提供小镇聊天工具（公开说明中为列出住客、查询住客状态、查看地点与活动、前往地点、安排活动五项；具体工具定义与业务规则由 `chat.town` 注册，宿主不硬编码工具清单）。
- 角色出发后，下一站先显示为目的地，抵达并开始动作后才显示实际活动。收起右栏时，插件后台继续推进日程。

## 职责划分与数据归属

| 位置     | 职责                                                                                                                                                                                                  | 数据存放位置                                               |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 宿主后端 | 维护角色库、会话与运行的角色绑定；按权限提供受限目录接口 `townCharacters`；解析并锁定本轮住客授权；校验状态快照并拼装模型提示；在工具暴露与执行前复核授权并注入身份字段。                             | 宿主 SQLite（嵌入式关系数据库）保存角色卡与会话/运行快照。 |
| 宿主前端 | 详情页提供「入住角色」多选、搜索、保存与冲突刷新；Chat 右栏标签按权限与可见性推送当前角色快照，并在 `read-town-window` 返回时为同场住客补充头像。                                                     | 仅持有界面草稿、搜索词与当前快照，不持久化住客名单。       |
| 小镇插件 | 注册 `list-town-residents`、`set-town-residents`、`read-town-state`、`read-town-window` 命令与聊天工具；管理入住名单、版本号 `revision` 与入住代次 `residentGeneration`；推进后台日程并渲染右栏地图。 | 插件托管数据库保存入住名单、行程、点位与当前活动。         |

宿主不建立小镇专用表，也不向插件后台开放全量角色库。仅当插件满足 `supportsTownResidents`（标识为 `chat.town` 且同时声明 `character:town-state` 与 `character:town-residents`）时，宿主才向插件后台提供 `context.townCharacters`：

- `list(characterIds)`：只接受非空字符串数组（单项长度不超过 128 字符），自动剔除空白角色，仅返回匹配且仍存在的 `{ characterId, name }`，不暴露角色卡正文、头像或会话记录。
- `onDeleted(listener)`：角色库删除任意角色时触发无参通知，仅告知目录有变更；插件停用或卸载时自动注销监听。

[插件接口说明](../../packages/plugin-api/README.md) · [插件宿主](../../src/plugins/backend/plugin-host.ts) · [详情页入住组件](../../src/ui/default/features/settings/town-residents-section.tsx) · [工作区面板桥接](../../src/plugins/renderer/workspace-panel.tsx)

## 住客的运行授权边界

### 准入条件

一轮运行必须同时满足以下条件，才能以住客身份获得小镇提示与聊天工具：

1. 已启用的 `chat.town` 插件同时声明 `character:town-state` 与 `character:town-residents`。其他插件即使声明相同权限，也不会获得 `townCharacters`、角色快照接口或住客工具身份。
2. 会话模式为 `chat`，且不是内部会话，也不是上下文摘要、私有模型任务或带特殊 `variant`（运行变体）的运行。
3. 运行记录状态为 `running`，且 `run.sessionId` 与当前 `sessionId` 一致。
4. 运行绑定的角色快照不是空白角色，且与当前会话绑定的角色标识一致。
5. 调用插件命令 `read-town-state` 在 300ms 内返回有效对象，包含正安全整数 `residentGeneration`（`>= 1`），且读取完成时插件安装标识 `installation.key`（`${installationId}:${digest}`）未变化。

旧版未声明 `character:town-residents`、只声明 `character:town-state` 的 `chat.town` 保留原有提示行为，但不会暴露任何小镇工具。

### 工具可见范围与校验层级

| 校验层             | 所在模块                                                                                                                                             | 校验内容                                                                                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 插件与界面准入层   | [plugin-host.ts](../../src/plugins/backend/plugin-host.ts) · [use-plugin-tab-panels.ts](../../src/ui/default/features/chat/use-plugin-tab-panels.ts) | 按 `chat.town` 标识与权限组合决定是否提供 `townCharacters`、详情页入住区块与标签头像投影。                                                                                         |
| 运行准入层         | [compose-services.ts](../../src/backend/bootstrap/compose-services.ts) · [town-run-access.ts](../../src/backend/bootstrap/town-run-access.ts)        | 在构造动态工具定义与小镇提示时校验运行状态、会话角色一致性和插件安装标识，并按 `runId` 记录本轮授权 `TownGrant`；运行结束时由 `finished(runId)` 清理。                             |
| 工具注册与执行层   | [tool-registry.ts](../../src/plugins/backend/tool-registry.ts)                                                                                       | 仅在 `chat` 模式且存在有效 `townActor` 时暴露 `chat.town` 工具；每次执行前复核插件存活、模式、`runId`/`sessionId` 匹配、未中止信号，并重新调用 `resolveTownActor` 复核身份与代次。 |
| 快照投影与参数校验 | [town-context.ts](../../src/backend/models/town-context.ts) · [tool-registry.ts](../../src/plugins/backend/tool-registry.ts)                         | 用 Zod（数据结构校验库）严格校验状态快照、点位与活动匹配关系（移动状态超 15 秒且未暂停时降级为 `idle`）；工具入参按 JSON Schema（JSON 数据结构规范）校验，模型无法伪造上下文身份。 |

通过复核后，宿主将本轮确定的 `characterId` 与 `residentGeneration` 注入工具处理器上下文 `PluginToolContext`。工具审批继续沿用通用插件规则：`access` 为 `write` 在「请求审批」档位确认，`read` 与 `local` 不弹确认。

## `residentGeneration` 校验

`town-run-access.ts` 为每个 `runId` 维护一条内存授权记录 `grants`。本轮首次调用 `current(context)` 时，宿主把探测得到的 `{ installation, actor: { characterId, residentGeneration } }` 写入 `grants`；若首次探测未通过，则将该 `runId` 锁定为 `null`。本轮后续每次读取提示或执行工具时，都会重新探测并与首次记录逐项比对。

这套校验防范五类越权与错位问题：

1. **运行中途退住**：运行开始时角色已入住，运行中用户取消入住，后续 `read-town-state` 不再返回有效 `residentGeneration`，该轮剩余工具调用立即被拒绝（`plugin-tool-unavailable`）并隐藏提示。
2. **退住后重新入住复用旧轮次**：角色退住后再次入住，插件递增 `residentGeneration`。旧运行持有的旧代次不再匹配，无法借新入住继续执行，只有新发起的运行才会绑定新代次。
3. **本轮中途入住导致中途提权**：运行开始时角色未入住（或首次探测失败），`grants` 已将该 `runId` 锁定为 `null`，本轮内即使角色随后入住也不会突然获得小镇提示或工具。
4. **插件热更新或重装**：`installation.key` 包含安装标识与摘要，插件替换后旧运行的授权自动失效。
5. **跨运行复用工具闭包**：工具执行时同时校验 `context.runId` 与 `context.sessionId` 必须等于生成定义时绑定的 `grant.context`。

## 失败路径

| 场景                   | 当前处理方式                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 300ms 超时             | `town-run-access.ts` 与 `town-context.ts` 均对 `read-town-state` 加 300ms `AbortSignal.timeout(300)`。超时或抛错时返回 `null`，普通聊天照常发送。若本轮首次探测即超时，`grants` 锁定该 `runId` 为 `null`；工具执行期复核超时则抛 `plugin-tool-unavailable`。 |
| 名册冲突（`conflict`） | 保存名单时携带上次读取的 `revision`。插件发现版本不匹配时返回最新名单、最新 `revision` 与 `conflict: true`。详情页覆盖本地勾选并禁用保存按钮，提示「入住名单已在其他地方更新，请按当前名单重新选择。」，提供「重新读取」按钮，并重新拉取角色库。             |
| 读写名单失败           | 读取或保存命令抛错，或返回结果不符合预期结构时，界面分别提示「暂时无法读取入住名单，请重试。」或「入住名单未能保存，请重试。」，并显示「重新读取」按钮。                                                                                                     |
| 角色卡被删除           | 角色库 `onDeleted` 触发 `pluginHost.notifyTownCharacterDeleted()`，异步通知 `chat.town` 核对名单并停止已删角色日程；通知异常只记警告日志，不阻断删卡。会话绑定与运行快照不一致时，运行准入返回 `null`。                                                      |
| 插件被停用或卸载       | 后台置 `token.active = false`、注销删卡监听、`tools.remove('chat.town')` 中止并移除工具，后续 `townCharacters` 调用抛 `plugin-town-character-unavailable`。详情页隐藏入住区块；右栏立即关闭头像/状态权限并移出标签。                                         |

## 验证

### 现有测试覆盖

| 测试文件                                                                                     | 运行入口                     | 覆盖内容                                                                                                                       |
| -------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [town-run-access.test.ts](../../src/backend/bootstrap/town-run-access.test.ts)               | `node --test` 直接运行       | `residentGeneration` 首次绑定、退住与重入使旧运行失效、新运行绑定新代次、未入住隐藏提示且不中途提权、旧版状态接口兼容。        |
| [town-context.test.ts](../../src/backend/models/town-context.test.ts)                        | `node --test` 直接运行       | 过街与到达提示、移动超 15 秒降级为 `idle`、公园/咖啡厅/家中点位与活动一致性、暂停态保留点位与代次、非法或多余字段返回 `null`。 |
| [plugin-host.test.ts](../../src/plugins/backend/plugin-host.test.ts)                         | `pnpm test:plugins`          | `townCharacters.list` 过滤无效角色与非法入参校验、`onDeleted` 仅通知 `chat.town`、其他插件无法获得接口与通知。                 |
| [tool-registry.test.ts](../../src/plugins/backend/tool-registry.test.ts)                     | `pnpm test:plugins`          | 无 `townActor` 时隐藏 `chat.town` 工具、注入宿主身份、拒绝伪造入参、无关插件无住客字段、跨运行/退住/代次变更拒执行。           |
| [town-residents-electron.test.ts](../../tests/town-residents-electron.test.ts)               | `pnpm test:plugins:electron` | 真实 Electron（跨平台桌面应用框架）窗口中详情页排除空白助手、搜索、多选保存、外部修改触发 `conflict` 后刷新名单与新角色。      |
| [workspace-plugin-tabs-electron.test.ts](../../tests/workspace-plugin-tabs-electron.test.ts) | `pnpm test:plugins:electron` | 非 `chat.town` 插件声明相同权限时在 Chat 模式下仍不获得 `onCharacterChange`。                                                  |

### 现有缺口

以下行为当前没有自动化测试覆盖（仅列出缺口，本次不补充测试）：

1. **脚本接入**：`town-run-access.test.ts` 与 `town-context.test.ts` 尚未加入 `package.json` 的 `pnpm test:plugins` 或其他命名脚本。
2. **300ms 超时路径**：尚未测试 `read-town-state` 超时导致首次锁定为 `null`，以及工具执行期复核超时拒绝执行。
3. **同场住客头像投影**：`workspace-panel.tsx` 中 `read-town-window` 为 `occupants` 注入头像、跳过当前聊天角色、以及切换可见性或角色时丢弃过期返回，尚无自动化测试。
4. **删卡端到端联动**：从角色库删卡触发 `notifyTownCharacterDeleted` 到插件停止日程及详情页名单更新，尚无桌面测试。
5. **运行中停用插件与完整模型链路**：运行中停用或更新 `chat.town`、以及 `compose-services.ts` 与 `model-driver.ts` 联合校验（内部会话排除、角色绑定不一致、运行时消息追加）尚无集成或桌面测试。
6. **详情页读写失败恢复**：`TownResidentsSection` 处于 `loadFailed`、`saveFailed` 状态以及点击「重新读取」恢复的交互尚未在桌面测试中覆盖。

## 待确认

以下行为在当前代码中存在边界或意图不明确之处，需进一步确认：

1. **两个单元测试未接入 `package.json` 脚本**：`src/backend/bootstrap/town-run-access.test.ts` 和 `src/backend/models/town-context.test.ts` 未登记在 `pnpm test:plugins`（或其他脚本）中，这是有意独立运行还是遗漏登记？
2. **`town-context.ts` 中 `residentGeneration` 的保留用途**：`town-run-access.ts` 在调用 `readTownPromptState` 前已经剥离了 `residentGeneration`，且 `townStateMessage` 不输出该字段，但 `town-context.ts` 的 `snapshot` 仍声明了可选的 `residentGeneration`。它仅用于兼容旧路径和单元测试，还是计划后续在状态提示中使用？
3. **首次探测 300ms 超时后整轮锁定为 `null`**：当新版插件在运行首次探测时偶发超时，`town-run-access.ts` 会把该 `runId` 永久记为 `null`，后续步骤不再重试。这是为了保证本轮授权严格单调（不在运行中途新增工具），还是希望允许瞬时超时后在同轮重试？
4. **详情页与后台权限判断不完全一致**：`plugin-detail-page.tsx` 显示「入住角色」区块只检查 `chat.town` 与 `character:town-residents`，而后台 `supportsTownResidents` 要求同时声明 `character:town-state` 和 `character:town-residents`。两者是否需要保持完全一致的权限条件？
