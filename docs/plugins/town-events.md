# 陪伴小镇随机事件

本文说明「陪伴小镇（`chat.town`）」随机事件功能的宿主扩展点、职责边界、配额与意图台账、隐私隔离、离线补算约定、普通聊天注入与日志头像投影规则。[工作区插件](./workspace-plugins.md) · [插件托管数据库](./plugin-storage.md)

## 职责分工

| 层级                | 职责                                                                                                                                                                                                                                                                                                                                    | 持久化归属                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 宿主（LimeA）       | 提供接口版本 16 与 `character:town-events` 权限校验；在插件详情页提供总开关、每日润色上限（0 / 1 / 3 / 5）与「清空小镇日志」转发入口；提供受限后台润色服务 `townEvents.polish` 与 `townEvents.getSettings`；校验并按条件在普通 `chat` 模式注入近期公开事件；在 `chat.town.map` 面板可见时为 `read-town-events` 返回补齐已入住角色头像。 | 宿主主库（迁移 `0114_town_events`）仅保存总开关、每日润色上限和润色意图台账（`town_event_settings`、`town_event_polish_jobs`）；**不保存事件列表或住客关系**。 |
| 插件（`chat.town`） | 负责事件触发窗口（如每 30 分钟检查、最小间隔 20 分钟、每日事件总数不超过 8 条）、模板生成、去重与冷却、住客熟悉度计数、离线补算以及右栏面板「小镇日志」展示与「和 TA 聊聊」草稿插入。                                                                                                                                                   | 插件托管数据库（`storage/plugin-data/chat.town/databases/`）保存事件日志、住客关系与游标。                                                                     |

宿主不新增后台轮询或事件模拟器，也不向插件后台开放通用 `privateModel` 或完整角色卡读取权限。

## 准入条件与接口契约（接口版本 16）

`AbilityPluginContext.townEvents` 仅在以下条件全部满足时由宿主注入（由 `supportsTownEvents` 判定），其他插件即使声明也不会获得该能力：

1. 插件清单 `apiVersion` 为 `16`（旧版本声明 `character:town-events` 时清单校验直接拒绝）；
2. 插件标识 `id` 为 `chat.town`；
3. 清单同时声明 `character:town-state`、`character:town-residents` 与 `character:town-events`。

### 后台能力签名

```ts
export interface PluginTownEvents {
  polish(input: TownEventPolishInput): Promise<TownEventPolishResult>;
  getSettings(): Promise<{ enabled: boolean; dailyPolishLimit: number }>;
}
```

- `getSettings()`：返回宿主当前总开关与每日润色上限，插件据此决定是否生成事件及是否请求润色。
- `polish(input)`：对插件已生成的模板事件进行受控润色，返回 `{ status: 'polished', text }` 或明确的降级状态（`'disabled' | 'quota-exceeded' | 'no-model' | 'invalid-resident' | 'failed' | 'unknown'`），不向插件抛出未处理异常。

## 配额、意图优先与重启恢复

- **默认值**：总开关默认关闭（`enabled = 0`）；每日 AI（人工智能）润色上限默认 `3` 次，可选 `0 / 1 / 3 / 5`（设为 `0` 即纯模板模式，零模型调用）。
- **调用前校验**：宿主依次校验输入格式、总开关已开启、参与角色均经 `read-town-state` 复核为当前住客（`residentGeneration` 匹配），随后在**单个 SQLite（嵌入式关系数据库）事务**内检查 `eventKey` 幂等、当日已占用配额与角色仍在 `character_library` 且非空白助手，并先写入 `state = 'claimed'` 的意图记录，再发起模型请求。
- **当日配额统计**：按设备本地自然日（`local_day`）统计 `state IN ('claimed', 'polished', 'failed', 'unknown')` 的记录数（润色失败同样占用配额，避免插件换 `eventKey` 反复调用模型），达到 `daily_polish_limit` 后拒绝继续调用模型并返回 `quota-exceeded`。并发请求在单事务串行占位下不会超额。
- **`eventKey` 幂等**：相同 `eventKey` 再次请求直接返回既有结果或状态，不重复扣除当日配额。
- **重启恢复**：应用启动、插件加载前执行 `recoverTownEventPolishJobs()`，将遗留的 `claimed` 一律结算为 `unknown`，**绝不自动重放**，且 `unknown` 仍计入当日配额。
- **取消与丢弃**：关闭总开关、停用插件、删除参与角色或触发 15 秒超时（`AbortSignal`）时，进行中的润色任务中止；关闭开关、停用插件或删卡触发的中止会将任务标为 `skip` 并丢弃返回文本，已发出后的超时记为 `unknown`。
- **输出预算**：润色输出限定为 1–2 句、不超过 200 字符，`maxOutputTokens` 不超过 256。

## 隐私与人设边界

宿主构造润色提示词时**仅读取 `character_library` 与 `character_revisions` 中的公开卡面字段**（名字、简介、性格与语气摘要），**严禁读取**以下任何数据：

- 会话与私聊记录（`sessions`、`messages`、`message_parts`）；
- 记忆库数据（`memory_buckets`、`memory_entries`、`memory_entry_revisions`）；
- 团队私聊与群聊记录（`team_letters`、`team_group_messages`）。

## 离线补算约定（插件侧）

应用关闭超过一定时长后重新打开时，由 `chat.town` 插件按自身游标轻量补算 1–2 条「离开期间发生的小事」。离线补算**约定只使用内置模板（零模型调用）**，避免长时间离线后突发模型费用；宿主不单独实现离线补算逻辑。

## 普通聊天注入规则

- 插件可在 `read-town-state` 的快照中可选返回 `recentEvents`（最多 2 条，每条不超过 120 字符；超出部分由宿主严格校验并截断，非法类型会被安全忽略）。
- 仅当同时满足以下条件时，宿主才将 `recentEvents` 附在【当前小镇状态】末尾注入模型提示，否则忽略该字段、聊天照常进行：
  1. 当前为普通 `chat` 模式（**绝不注入 Team 私聊或部门群聊**）；
  2. 插件满足 `supportsTownEvents`；
  3. 宿主「小镇随机事件」总开关已开启；
  4. 本轮 `residentGeneration` 住客代次校验通过。

## 设置入口与日志头像投影

- **设置入口**：在「设置 → 插件 → 陪伴小镇」详情页「入住角色」区块下方显示「小镇随机事件」区块（仅对满足 `supportsTownEvents` 且已启用的插件显示），经受限 preload / IPC（进程间通信）读写开关与每日润色上限；「清空小镇日志」按钮通过既有 `pluginCommand` 转发插件命令 `clear-town-events`。
- **日志头像投影**：在 `chat` 模式且 `chat.town.map` 面板可见、插件声明 `character:town-resident-avatars` 时，宿主对面板命令 `read-town-events` 的返回（`{ events: [{ participants: [{ characterId, ... }] }] }`）按与 `read-town-window` 相同的规则补充参与住客头像：仅补充当前已入住角色的安全头像数据地址（不暴露本机磁盘路径），当前会话绑定角色沿用会话绑定版本。

## 验证

- `pnpm check:database-migrations`：验证 `0114_town_events.sql` 与冻结迁移清单。
- `pnpm test:database`：覆盖 `town-events.test.ts`（默认关闭、配额、幂等、重启恢复与取消）。
- `pnpm test:plugins`：覆盖清单版本 16 校验、能力隔离、并发配额、隐私断言、异常降级、`town-context` 注入与头像投影。
- `pnpm test:plugins:electron`：包含 `tests/town-events-electron.test.ts`（`apiVersion: 16` 内联夹具插件端到端验证）。
