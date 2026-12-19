# 运行限制与默认值索引

核对日期：2026-10-19。本文汇总生产代码中的运行限制、超时、资源预算和主要调节值，帮助定位和评估修改影响。源码是当前行为的依据；文档用于导航，不作为运行时配置读取。

“有名字的常量”“集中定义”“用户可配置”是三件事。部分限制目前直接写在校验或函数调用里，也收录在下表。测试看门狗、开发探针、协议标识和数据格式版本不属于生产运行策略，不列入本索引。字号、颜色、组件尺寸及间隔以[主题令牌](../../src/ui/default/theme/tokens.css)为入口。

## 是否需要集中配置

按用途组织，避免建立一个所有模块都依赖的通用常量文件：

- **运行策略**：模型步骤共享截止、请求重试次数和退避策略，在对应模块集中定义，通过参数注入。确实需要让用户调整时，再接设置存储和界面。
- **数据及资源约束**：消息字节上限、字段长度、映射复杂度、请求队列上限，保留所属模块的强制校验。需要多层共用同一约束时，再提取共享契约，不随普通偏好配置放宽。
- **模块调节值**：快照频率、界面分页大小、窗口保存防抖，先保留局部常量。出现实际调整需求或多个消费者时，再决定是否集中。
- **模型自身能力**：上下文容量、最大输出 Token（模型计量单位）来自模型目录及档案设置，不维护另一份全局模型能力表。

仅移动只读常量通常不会改变行为；变成可修改配置则必须明确校验、默认值和生效时机。后续运行策略可复用 TypeScript（带类型检查的开发语言）的只读类型和项目已有 Zod（运行时数据校验库），由后台装配注入，不需要新增配置框架。配置在一次运行开始时确定，后续修改作用于新运行；不要让执行中的请求读取共享可变对象。

本索引不新增用户设置；正文与推理共用的强制约束集中在共享消息契约，采样、批次与展示调节值保留模块内。请求重试和步骤时限可在偏好设置中调整，默认值见下表。

## 单轮执行与模型调用

| 项目 / 源码标识            | 当前值与单位                                                | 定义或执行位置                                                                                                                                                                              | 用途、配置入口与调整影响                                                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PERSIST_INTERVAL_MS`      | 250 毫秒                                                    | [run-output-persistence.ts](../../src/harness/core/run-output-persistence.ts)，`createRunOutputPersistence`                                                                                 | 输出快照的目标采样周期；目前局部固定。每个运行最多一个在途快照，慢写入时合并后续内容，实际间隔不保证恒为 250 毫秒。缩短会增加数据库写入；拉长会增大崩溃时可能丢失的尾部                                                                 |
| `MAX_MESSAGE_OUTPUT_BYTES` | 1,048,576 字节，即 1 MiB（二进制容量单位）                  | [message-limits.ts](../../src/shared/contracts/message-limits.ts)，内核输出与仓储共用                                                                                                       | 限制正文和可见推理的合计规模；超限停止模型，保存预算内完整字符和截断终态。它是文本字节数，不是 Token 数；修改需同步检查本节下方的消息保存约束                                                                                           |
| 快照并发                   | 每个运行最多 1 个在途写入                                   | [run-output-persistence.ts](../../src/harness/core/run-output-persistence.ts)，`pending`                                                                                                    | 控制写入积压，末尾保存等待前一个快照结束。属于执行机制，不是用户开关                                                                                                                                                                    |
| 同会话活动运行             | 每个会话最多 1 个 `running`（运行中）记录                   | [repositories.ts](../../src/infrastructure/database/repositories.ts)，`beginRun`                                                                                                            | 事务内判断忙碌和请求去重；不同会话可并行。不是内存计数，不能只修改内核的活动记录表来放宽                                                                                                                                                |
| 会话待发队列条数           | 每个会话最多 100 条（排队、编辑中、等待引导、已冻结未请求） | [session-inputs.ts](../../src/shared/contracts/session-inputs.ts)，`SESSION_INPUT_LIMITS.pendingItems`；仓储入队事务执行                                                                    | 超限时入队返回 `limit-exceeded`，草稿保留不丢。已派发或已进入请求的记录不计入                                                                                                                                                           |
| 会话待发队列总字节         | 4,194,304 字节，即 4 MiB                                    | 同上，`pendingBytes`                                                                                                                                                                        | 待发正文的 UTF-8 字节合计；单条仍受 1 MiB 输入上限约束                                                                                                                                                                                  |
| 单条引导正文               | 32,000 字符                                                 | 同上，`steerChars`                                                                                                                                                                          | 超长消息仍可普通排队，只是不能作为运行中引导投递                                                                                                                                                                                        |
| 单次模型调用总时限         | 默认 60,000 毫秒；允许正整数，最大 2,147,483,647 毫秒       | [text-stream.ts](../../src/integrations/models/text-stream.ts)，`ModelTextRequest.timeoutMs` 与 `streamModelText`                                                                           | 覆盖连接与读取。调用接口允许参数覆盖，正式后台驱动传入偏好设置确定的步骤剩余时限。这个数值校验上界不是推荐等待时间，也不是多步骤任务的总时限                                                                                            |
| `maxRetries`               | 0 次                                                        | [text-stream.ts](../../src/integrations/models/text-stream.ts)，`streamText` 参数                                                                                                           | AI SDK（模型调用开发工具包）的内置请求重试关闭；应用侧唯一循环默认重试两次，可在偏好设置中调整为 0–5 次，见下一节                                                                                                                       |
| `streamRetries`            | 0 次                                                        | [text-stream.ts](../../src/integrations/models/text-stream.ts)，`streamText` 参数                                                                                                           | SDK 流重试关闭；纯思考临时故障由内核持久确认后重试。正文和工具意图出现后不自动重发                                                                                                                                                      |
| 单次输出上限               | 默认不额外限制；自定义为正整数词元数                        | [model-preferences.ts](../../src/shared/contracts/model-preferences.ts)、[output-budget.ts](../../src/backend/models/output-budget.ts)                                                      | 偏好设置对主代理、子代理共用，下一次请求生效；与模型档案和目录上限取较小值，思考计入额度，不再兜底为 4,096                                                                                                                              |
| 模型最大输出               | 目录值，按渠道和模型不同                                    | [model-driver.ts](../../src/backend/bootstrap/model-driver.ts)、[output-budget.ts](../../src/backend/models/output-budget.ts)                                                               | 按窗口 95% 减去完整输入估算请求额度；估算余量不足时保留窗口 10% 以内的小额度，不仅凭估算拒绝请求。压缩使用同一小额度预留。Anthropic 协议无法确认上限时要求配置，避免 SDK 隐式使用 4,096；估算不包含图片实际词元，供应商容量仍是最终约束 |
| 温度                       | 0–2，含边界                                                 | [model-settings-store.ts](../../src/main/settings/model-settings-store.ts)，`modelParametersSchema`；[model-factory.ts](../../src/integrations/models/model-factory.ts)，`connectionSchema` | 档案中可配置。修改应用接受范围要同时核对界面校验和实际协议，数值合法不代表厂商一定接受                                                                                                                                                  |

**输出字节上限由共享契约统一**：内核与仓储共用 `MAX_MESSAGE_OUTPUT_BYTES`；正文和可见推理共用一次助手输出预算，不各占 1 MiB。输入校验独立保留 1 MiB，其预算不与助手输出相减；修改时仍需核对输入校验、历史预算和传输暂存限制。

请求重试复用 SDK 公开退避工具，Harness（智能体运行与编排内核）负责决定何时允许调用及保存运行事实。供应商请求重试、流重试、工具重试和重启恢复不是同一种行为；不能让一个 `retryCount`（重试次数）同时控制它们。结果不明的副作用不因开启重试而自动重放。

## 请求重试与诊断保留

MCP（模型上下文协议）另有独立预算：[共享契约](../../src/shared/contracts/mcp.ts)限制每服务 256 个工具、每工作区启用 64 个、定义 64 KiB、输入 30,000 字节、保留结果 256 KiB、协议消息 1 MiB。连接 15 秒，调用默认 60 秒且最多 300 秒，最多发现 8 页；单次工具调用不自动重发，进度通知不延长绝对超时。使用与恢复边界见 [MCP 服务](../plugins/mcp.md)。

| 项目                        | 当前值                                        | 定义或执行位置                                                                  | 边界                                                                     |
| --------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `MODEL_MAX_ATTEMPTS`        | 同一步最多 6 次尝试，含首次                   | `shared/contracts/model-attempts.ts`、`backend/models/retrying-model-driver.ts` | 偏好设置可选择重试 0–5 次，默认 2 次；SDK 内置重试关闭                   |
| 模型步骤时限                | 默认 300,000 毫秒，可选 60,000–1,800,000 毫秒 | 偏好设置与 `harness/core/model-attempt-lifecycle.ts`                            | 正式聊天普通和图片请求共用用户设置；一次运行开始时固定，重试和输出不重置 |
| 独立调用回退时限            | 普通 60,000／图片 180,000 毫秒                | `harness/core/model-step.ts`                                                    | 未注入用户偏好的调用使用回退值；单次模型适配器默认 60 秒                 |
| 本地退避                    | 初始 2,000 毫秒，随后加倍                     | 生命周期与退避函数                                                              | 合法服务端建议优先，超过剩余时限或 60 秒不请求                           |
| 暂存空前奏                  | 32 事件／8 KiB                                | `integrations/models/text-stream.ts`                                            | 任一超限即无效响应，不扩大安全重试区间                                   |
| `MODEL_RESPONSE_BODY_BYTES` | 16 KiB                                        | 共享契约、`integrations/models/model-failure.ts`                                | 先脱敏再按完整字符截断；原文超过 65,536 个字符串长度单位直接省略         |
| 正文保留                    | 30 天且最近 1,000 条                          | `infrastructure/database/model-attempts.ts`                                     | 只清正文；活动、等待、终态未确认运行受保护                               |
| 维护调度                    | 启动、失败保存、运行终结、每小时；每批 100 条 | `application/conversations/model-attempt-cleanup.ts`                            | 合并触发，批次短事务，失败不回滚模型结果                                 |

实现与界面说明见[模型请求重试与响应详情](../models/model-retry.md)。每个模型步骤最多 6 次尝试，实际次数由重试设置决定；运行的步骤数和请求总次数不设固定上限。重试不增加步骤数或重跑工具，请求历史查询不再按 150 条截断。

## 消息分块与展示交接

| 项目 / 源码标识                                                       | 当前值与单位                                                  | 定义或执行位置                                                                       | 用途与调整影响                                                                                            |
| --------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `MAX_MESSAGE_PARTS`                                                   | 每条消息最多 256 块                                           | [message-limits.ts](../../src/shared/contracts/message-limits.ts)                    | 内核和仓储共同限制分块数量；只能追加，终态内容不能改写                                                    |
| `MAX_MESSAGE_PART_ID_LENGTH`                                          | 1–192 个字符串长度单位                                        | 同上                                                                                 | 独立分块标识；容纳旧消息标识加迁移后缀，不改变原消息 ID 上限                                              |
| `MAX_CONVERSATION_SUBSCRIPTIONS`                                      | 后台最多 64 个显示订阅                                        | 同上；[desktop-ipc.ts](../../src/main/ipc/desktop-ipc.ts)                            | 主进程准入与后台共同限制；切会话、刷新或窗口结束清理，关闭显示不取消运行                                  |
| `FRAME_INTERVAL_MS`                                                   | 16 毫秒                                                       | [conversation-stream.ts](../../src/application/conversations/conversation-stream.ts) | 合并即时增量的目标间隔，终态立即发布；不是数据库采样周期                                                  |
| `FRAME_TEXT_BYTES`                                                    | 65,536 字节                                                   | 同上                                                                                 | 待发布批次达到阈值即切批；单个增量可能超过阈值，但受助手总预算约束                                        |
| `SNAPSHOT_ATTEMPTS`                                                   | 最多 4 次                                                     | 同上                                                                                 | 读库期间新运行改变消息页时重读；不得用旧页面配新水位，耗尽后要求重新打开                                  |
| `CONVERSATION_FRAME_BUFFER_LIMIT` / `CONVERSATION_FRAME_BUFFER_BYTES` | 64 帧 / 1,048,576 字节，任一超过上限即恢复                    | [message-events.ts](../../src/ui/default/features/chat/message-events.ts)            | 快照到达前和读取器处理期间的暂存；按帧序列化字节累计，溢出重取整份快照，不删半段继续拼接                  |
| `REASONING_PREFERENCE_LIMIT`                                          | 最近最多 256 个分块选择                                       | 同上及聊天工作区钩子                                                                 | 显式展开偏好有界；短期切会话保留，窗口刷新从默认收起开始                                                  |
| 推理摘要 / 阅读阈值                                                   | 摘要 160 个字符；外层顶部或底部 96 像素、推理内部底部 24 像素 | 同上及 [message-list.tsx](../../src/ui/default/features/chat/message-list.tsx)       | 摘要取最新非空行；推理耗时每 1 秒更新，内部跟随与外层分页独立；分页和跟随底部只影响阅读，不能修改执行状态 |

每个当前分块最多暂存一个末尾高代理项；不把半个字符计入字节预算或提交快照。完整字符合并后统一按 UTF-8 计量，截断不产生半个代理对。

活跃运行与未确认终态保留当前有界累计输出，供重开展示订阅补齐尚未写入的尾部。已确认且没有订阅的终态副本释放；未确认副本保留到持久终态核对或后台退出，明确显示核对提示，不把内存副本当成数据库事实。首次终态未确认后停止准入新运行，仅允许已有请求键的幂等核对，避免新会话无限累积未知输出。后台重启只恢复已保存分块，不重新发模型请求。

## 历史消息、字段及分页

| 项目 / 源码标识                       | 当前值与单位                                                         | 定义或执行位置                                                                                                                                                                        | 用途、配置入口与调整影响                                                                                |
| ------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `MAX_HISTORY_MESSAGES`                | 最多 64 条完整消息                                                   | [chat-service.ts](../../src/application/conversations/chat-service.ts)，`readHistory`                                                                                                 | 限制本次请求读取的历史条数；用户和助手消息分别计数，不是 64 轮。本次输入另行追加，目前不可配置          |
| `MAX_HISTORY_BYTES`                   | 256,000 个 UTF-8（字符编码）字节                                     | [chat-service.ts](../../src/application/conversations/chat-service.ts)，`readHistory`                                                                                                 | 进一步限制历史正文；不是上下文 Token 预算，也不含本次追加的输入。修改要评估读取规模和模型实际上下文容量 |
| 历史候选页                            | 最近最多 100 条消息摘要                                              | [chat-service.ts](../../src/application/conversations/chat-service.ts)，`listMessages` 调用                                                                                           | 然后筛选完整消息并应用两项历史预算；不会为了凑满 64 条无限向前翻页。调大需同步检查仓储分页上限          |
| 单条输入 / 保存正文                   | 最多 1,048,576 字节                                                  | [chat-service.ts](../../src/application/conversations/chat-service.ts)，`startInputSchema`；[repositories.ts](../../src/infrastructure/database/repositories.ts)，`content`           | 输入先在应用层校验，所有保存正文再经仓储校验；与助手输出上限联动，详见前节                              |
| 会话、运行、消息 ID（标识符）及请求键 | 1–128 个字符串长度单位                                               | [repositories.ts](../../src/infrastructure/database/repositories.ts)，`id`；[chat-service.ts](../../src/application/conversations/chat-service.ts)，输入校验                          | 约束标识及去重键；字符串校验按 JavaScript（脚本语言）长度计数，不按 UTF-8 字节数                        |
| 会话标题                              | 仓储最多 256；自动标题截取首行最多 72 个 Unicode（字符编码标准）码点 | [repositories.ts](../../src/infrastructure/database/repositories.ts)，`sessionInput`；[chat-service.ts](../../src/application/conversations/chat-service.ts)，`titleFrom`             | 保存校验与自动展示策略不同；不能把 72 当作仓储上限                                                      |
| 运行模型引用 / 错误码                 | `modelRef` 最多 256；`errorCode` 最多 128                            | [repositories.ts](../../src/infrastructure/database/repositories.ts)，`runInput` / `finishInput`                                                                                      | 限制运行记录元数据长度，不包含供应商异常正文                                                            |
| 仓储分页 `pageSize`                   | 每页 1–100 条，缺省 50                                               | [repositories.ts](../../src/infrastructure/database/repositories.ts)，`sessionPage` / `messagePage`                                                                                   | 同时用于会话和消息查询；界面及历史读取必须落在范围内                                                    |
| 消息 / 会话预览                       | 最多 160 个字符                                                      | [repositories.ts](../../src/infrastructure/database/repositories.ts)，`MESSAGE` / `touchSession`；[message-events.ts](../../src/ui/default/features/chat/message-events.ts)，实时预览 | 不截断保存正文。数据库字符串截取与界面字符串截取实现不同，不保证逐字相同；统一展示要求时要同时检查两层  |
| 时间戳、消息序号、输出版本            | 不超过 `Number.MAX_SAFE_INTEGER`，即 9,007,199,254,740,991           | [repositories.ts](../../src/infrastructure/database/repositories.ts)，相关数值校验                                                                                                    | 限制为 JavaScript 能精确表示的整数；还各自有非负或正整数校验。不是可调的业务额度                        |

## 数据库与后台进程

| 项目               | 当前值与单位                          | 定义或执行位置                                                                       | 用途、配置入口与调整影响                                                                 |
| ------------------ | ------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| 数据库锁等待       | `busy_timeout = 5000`，即 5 秒        | [open-database.ts](../../src/infrastructure/database/open-database.ts)，初始化连接   | 写锁忙碌时的等待时限；不是整项数据库操作或整次升级的总超时。目前固定在连接配置           |
| 数据库在途请求上限 | 256 个                                | [client.ts](../../src/infrastructure/database/client.ts)，`request`                  | 待回执数达到上限时拒绝新普通请求，关闭请求例外。不是允许 256 个并行数据库写事务          |
| 升级备份保留       | 最新最多 5 个符合命名规则的升级前备份 | [open-database.ts](../../src/infrastructure/database/open-database.ts)，升级备份清理 | 不等于所有用户备份只保留 5 个；不会用这条规则删除任意文件。调小会缩减回退历史            |
| 后台启动等待       | 30,000 毫秒                           | [backend-host.ts](../../src/main/backend/backend-host.ts)，`start`                   | 等待辅助进程就绪；超时判启动失败。修改需评估数据库锁等待、升级和备份耗时                 |
| 后台关闭等待       | 15,000 毫秒                           | [backend-host.ts](../../src/main/backend/backend-host.ts)，`dispose`                 | 超时判关闭失败并回收进程，不能当作成功取消或成功关库。与模型调用时限分别负责不同生命周期 |

## 工作区、审批与沙箱准备

| 项目             | 当前值与单位                                                | 定义或执行位置                                                                                                                                         | 用途与调整影响                                             |
| ---------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| 最近项目目录     | RECENT_WORKSPACE_LIMIT = 10 条                              | [workspaces.ts](../../src/shared/contracts/workspaces.ts)                                                                                              | 成功选择置顶去重，托管目录不计入；移除入口不删除文件和历史 |
| 临时草稿缓存     | DRAFT_CACHE_LIMIT = 32 份                                   | [use-workspace-choice.ts](../../src/ui/default/features/chat/use-workspace-choice.ts)                                                                  | 有界保留文字与选择，迟到结果只更新仍有效的原草稿           |
| 待审批查询与参数 | 最多 4 条；路径 4096 字符，标识 192 字符，参数 JSON 2 MiB   | [approvals.ts](../../src/infrastructure/database/approvals.ts)                                                                                         | 工具输入另受各工具参数上限限制                             |
| 文件临时授权     | 当前运行，Read 精确到单个文件；写入精确到单个文件           | [file-authorization.ts](../../src/application/conversations/file-authorization.ts)                                                                     | 不继承到其他会话或下一运行，结束及中断后失效               |
| Windows 初始化   | SANDBOX_INSTALL_TIMEOUT_MS = 120000 毫秒                    | [setup-driver.ts](../../src/infrastructure/sandbox/setup-driver.ts)                                                                                    | 等待一次系统授权与安装；意图先持久保存，取消后明确重试     |
| Windows 恢复     | SANDBOX_RECOVERY_TIMEOUT_MS = 30000 毫秒，输出最多 256 KiB  | [setup-driver.ts](../../src/infrastructure/sandbox/setup-driver.ts)                                                                                    | 固定辅助程序与恢复参数，恢复失败不展示就绪                 |
| 界面状态查询     | 待审批 500 毫秒；准备中 1000 毫秒；状态接口不可用 2000 毫秒 | [tool-approval.tsx](../../src/ui/default/features/chat/tool-approval.tsx)、[sandbox-status.tsx](../../src/ui/default/features/chat/sandbox-status.tsx) | 单个在途状态读取，卸载或离开会话后停止；不重发执行或初始化 |

## 模型档案与推理映射校验

这些限制在保存入口或共享校验处生效；界面输入约束不能替代后台校验。

聊天请求的显式 `reasoningLevel` 还在 [chat-service.ts](../../src/application/conversations/chat-service.ts) 校验为最多 64 字符的档位标识，并由 [model-driver.ts](../../src/backend/bootstrap/model-driver.ts) 对照当前渠道目录或有效自定义映射校验。运行时可用字段由 [model-metadata.ts](../../src/shared/models/model-metadata.ts) 的 `isReasoningRequestPatch` 限制为推理字段；不允许映射修改连接、消息、工具、输出预算与 Responses 会话策略。旧配置保存格式不变。

目录的 `reasoning.forms` 限定可调控制形态，`reasoning.canDisable` 限定关闭结论；没有协议字段映射时不能由形态推导请求参数。`sampling.temperature` 明确不支持时，[model-factory.ts](../../src/integrations/models/model-factory.ts) 省略已保存温度，参数弹窗禁用输入；已保存的数值仍保留，温度数值校验范围保持 0–2。

用户授权的硬编码开关及已核实不可关闭例外集中在 [reasoning-toggles.ts](../../src/integrations/models/reasoning-toggles.ts)：MiniMax M3 的协议默认值、各厂商开启/关闭字段、Gemma 的自定义兼容地址要求。输入框显隐与后台准入共用 [model-reasoning.ts](../../src/shared/models/model-reasoning.ts)，不支持推理或不能关闭时不应用旧推理覆盖；默认值与临时选择不写入模型档案。具体映射见[模型说明](../models/models.md#聊天推理强度)。

| 项目 / 源码标识                      | 当前值与单位                                                             | 定义或执行位置                                                                                                                                                                 | 用途、配置入口与调整影响                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| 档案编号 / 名称 / 渠道及调用记录编号 | 档案编号最多 128；名称、`providerId`、`offeringId` 最多 256              | [model-settings-store.ts](../../src/main/settings/model-settings-store.ts)，各字段校验                                                                                         | 修剪首尾空白后要求非空；持久格式也使用这些校验，修改要考虑已保存设置的兼容性                                     |
| 接口密钥输入                         | 最多 4,096 个字符                                                        | [model-settings-store.ts](../../src/main/settings/model-settings-store.ts)，`saveInputSchema.apiKey`                                                                           | 保存入口只接收规定的 ASCII（基础字符集）范围；这是输入长度校验，不是对加密后数据的相同长度限制                   |
| 接口地址                             | 最多 2,048 个字符                                                        | [model-settings-store.ts](../../src/main/settings/model-settings-store.ts)，`baseURL`                                                                                          | 保存输入及持久格式约束；另外仍须通过地址与凭据分离校验                                                           |
| 上下文覆盖 / 请求输出预算            | 正整数，不超过 `Number.MAX_SAFE_INTEGER`                                 | [model-metadata.ts](../../src/shared/models/model-metadata.ts)，`contextWindow`；[model-settings-store.ts](../../src/main/settings/model-settings-store.ts)，`maxOutputTokens` | 用户可填写，但模型输出还受已知目录上限校验。上下文覆盖当前只保存配置，不因此改变历史组装预算                     |
| 推理档位数量                         | 1–16 个                                                                  | [model-metadata.ts](../../src/shared/models/model-metadata.ts)，`reasoningOverrideSchema.levels`                                                                               | 档位不得重复，默认档位必须属于清单；自定义映射还要覆盖对应档位                                                   |
| 每个推理档位名称                     | 1–64 个字符                                                              | [model-metadata.ts](../../src/shared/models/model-metadata.ts)，`levelSchema`                                                                                                  | 有字符格式和保留名称约束，长度不是唯一校验条件                                                                   |
| 自定义映射递归深度                   | 从根的 `depth = 0` 开始，`depth > 8` 拒绝                                | [model-metadata.ts](../../src/shared/models/model-metadata.ts)，`isJson`                                                                                                       | 控制嵌套复杂度；数组和对象子项递归时深度增加。不要把“8”简单解释成可任意嵌套 8 层对象                             |
| 每个数组 / 对象的宽度                | 每个数组最多 128 项，每个对象最多 128 个键值对                           | [model-metadata.ts](../../src/shared/models/model-metadata.ts)，`isJson`                                                                                                       | 控制各节点展开规模，仍同时受深度和字节上限约束                                                                   |
| 单档位映射 / 全部映射                | 单个对象序列化后最多 8,192 字节；整份 `patches` 序列化后最多 32,768 字节 | [model-metadata.ts](../../src/shared/models/model-metadata.ts)，`patchSchema` / `reasoningOverrideSchema`                                                                      | 计入 JSON（数据交换格式）序列化结果的 UTF-8 字节数。只能描述允许的推理字段，增大容量不解除保留字段和原型安全校验 |
| 档位输入框 / 映射编辑框              | `maxLength` 分别为 1,040 / 32,768 个字符串长度单位                       | [model-parameters-dialog.tsx](../../src/ui/default/features/settings/model-parameters-dialog.tsx)，两个输入控件                                                                | 限制用户键入的文本长度；与解析后的数量及 JSON 字节上限不同。修改共享校验时要复查界面，不能把字符数当字节数       |

## 界面读取与窗口策略

以下是界面调节值，不代表模型或仓储允许的数据规模。

轮次导航摘要在 `src/ui/default/features/chat/turn-navigation.ts` 局部定义：`TURN_PREVIEW_CHAR_LIMIT` 最多 220 个字符串长度单位（含截断省略号，不切开代理对），`TURN_PREVIEW_PARAGRAPH_LIMIT` 最多两段；只限制纯文本预览，不修改保存正文。提问显示两行、回复显示三行。`conversation-turn-navigator.tsx` 的卡片打开／关闭延迟为 120／80 毫秒；`workspace.css` 在聊天区宽度小于 864 像素时隐藏刻度，少于两轮不显示。刻度列表也复用虚拟列表，随现有每页 32 条的历史分页补齐，不自动拉取全部正文。尺寸与过渡集中在 `tokens.css` 的 `--ui-turn-nav-*`。

含图片标注草稿的撤销历史在 [composer-history.ts](../../src/ui/default/features/chat/composer-history.ts) 局部定义：`COMPOSER_UNDO_LIMIT` 最多 50 步，`COMPOSER_HISTORY_BYTES` 为 8 MiB。预算覆盖撤销、当前和重做快照中的完整原文与任务元数据（按字符串长度的两倍估算，并计入选区开销）；超限从最旧记录开始丢弃，当前草稿始终保留，单份当前草稿已超预算时不再保留旧快照。历史仅属于当前草稿组件，切换草稿或成功发送后不复用。

| 项目 / 源码标识                       | 当前值与单位                                                                     | 定义或执行位置                                                                                                | 用途、配置入口与调整影响                                                                      |
| ------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `MESSAGE_PAGE_SIZE`                   | 每次 32 条                                                                       | [use-chat-workspace.ts](../../src/ui/default/features/chat/use-chat-workspace.ts)                             | 消息首次加载和向前分页；小于仓储的 100 条上限。调大增加单次正文读取量                         |
| 最近会话读取                          | 最多 100 条                                                                      | [use-chat-workspace.ts](../../src/ui/default/features/chat/use-chat-workspace.ts)，初始化 / `refreshSessions` | 当前会话列表读取范围，不是数据库保存会话数量上限                                              |
| 虚拟列表 `overscan`（视口外预渲染量） | 8 项                                                                             | [message-list.tsx](../../src/ui/default/features/chat/message-list.tsx)，`useVirtualizer`                     | 控制视口附近额外挂载量；不限制历史消息总量                                                    |
| 列表滚动阈值                          | 距底部小于 96 像素时跟随；距顶部小于 96 像素时尝试加载更早消息                   | [message-list.tsx](../../src/ui/default/features/chat/message-list.tsx)，`onScroll`                           | 两个方向虽同为 96，用途不同；修改后检查滚动锚点及加载时机                                     |
| 上下文单位显示                        | 小于 1,000,000 除以 1,000 显示 K；从 1,000,000 起除以 1,000,000 显示 M，向下取整 | [model-metadata.ts](../../src/shared/models/model-metadata.ts)，`formatContextTokens`                         | 仅格式化展示，实际配置整数不截断。小于 1,000 也按该函数的 K 分支处理                          |
| 窗口偏好保存防抖                      | 250 毫秒                                                                         | [window-state-store.ts](../../src/main/windows/window-state-store.ts)，`save`                                 | 合并移动、缩放事件产生的保存；退出会调用 `flush`（立即保存）。与运行快照的 250 毫秒是独立策略 |
| 首次窗口尺寸                          | 可用工作区宽的 88%、高的 90%；首次尺寸分别封顶 2,000 / 1,200 个设备无关像素      | [window-placement.ts](../../src/main/windows/window-placement.ts)，`resolveWindowPlacement`                   | 首次打开使用比例与上限；已保存的用户尺寸不套用首次比例和上限，但仍校正到可用工作区            |
| 首次留边 / 最小尺寸                   | 单边留 16；名义最小宽高 840 / 560；小屏按工作区减 32 后收缩                      | [window-placement.ts](../../src/main/windows/window-placement.ts)，`margin` / `minWidth` / `minHeight`        | 随屏幕条件计算，不是固定要求所有屏幕至少达到该尺寸                                            |
| 保存的窗口坐标 / 尺寸校验             | 坐标 −1,000,000 到 1,000,000；尺寸为正整数且最多 1,000,000                       | [window-state-store.ts](../../src/main/windows/window-state-store.ts)，`coordinate` / `dimension`             | 拒绝损坏的窗口偏好；真正窗口还会按当前屏幕边界修正，不是推荐窗口大小                          |

## 文件引用与只读行定位

| 项目         | 上限或行为                                                           | 实现位置                                                                    |
| ------------ | -------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 预览窗口     | 256 KiB / 2,000 实际逻辑行，单行显示最多 8 KiB                       | `shared/contracts/files.ts`，`infrastructure/filesystem/file-browser-io.ts` |
| 普通片段扫描 | 1 MiB，和定位扫描预算分开                                            | `FILE_LIMITS.scanBytes`                                                     |
| 行定位扫描   | 最多额外 32 MiB，获得执行位后约 1 秒；每 64 KiB 检查取消与耗时       | `seekScanBytes` / `seekExecutionMs`，`file-line-seek.ts`                    |
| 定位队列     | 单独等待最多 2 秒，后台最多 2 个执行，每视图 1 个在途及最新 1 个等待 | `seekQueueMs`，`file-line-seek.ts`                                          |
| 稀疏行索引   | 最多 32 个文件、8 MiB 估算内存；按根、实际路径与文件身份核验         | `seekIndexFiles` / `seekIndexBytes`                                         |
| 上下文       | 目标行前最多 20 个逻辑行，可按预览预算缩减；恢复 Markdown 窗口时为 0 | `fileLocationSchema.contextBefore`                                          |
| 标签阅读状态 | 最多 12 份，记录绝对行及行内偏移、独立 Markdown 窗口滚动量           | `features/chat/files/file-view-controller.ts`                               |

定位的执行预算不包含排队等待；单次系统读取耗时不能硬性保证在一秒内完成，仍受现有 15 秒文件请求超时与清理路径约束。达到预算不能视为目标行不存在；只有已经核对到文件末尾，才返回带总行数的越界状态。检查点及预览句柄不跨后台实例复用。以上是实现预算，不能代替冷/热点击性能实测。

## 当前没有设置的总上限

- 内核没有应用级活动运行总数限制；已实现的是每会话一个运行，以及数据库请求队列限制。
- 模型档案数量和每档案模型数量目前没有 `.max` 数量上限；每个档案的模型清单至少一项，并检查重复及引用完整性。
- 模型请求时限由偏好设置决定，默认 5 分钟，包含同一模型步骤全部尝试与等待；当前没有多步骤任务总时限。工具调用和模型步骤不设固定次数上限，工具自身不自动重试。

以上是当前实现范围，不表示未来必须无限开放。加入新能力时，明确它的资源预算后再添加相应限制及索引记录。

## 维护与修改规则

1. 新增或调整生产限制时，同步更新本索引：写清值、单位、源码标识、归属模块、生效范围、可配置入口和联动位置。修改默认值时也注明它与强制上限的区别。
2. 需要集中时优先按模块组织，业务从装配层获得已校验的配置；共享数据约束放公开契约所在层。不要让界面、仓储和内核相互导入实现文件。
3. 对新配置沿用现有参数和设置入口；用户确实需要调整时才增加界面字段。缺省、非法值、旧版配置及运行中修改的行为必须明确。
4. 重试不只涉及次数：先明确能否重发、是否已有输出或副作用、总耗时预算和停止条件，再接配置。仍无法确认是否完成的操作保留未知状态，不自动重放。
5. 调整后运行涉及模块的已有行为测试。例如执行与取消用 `pnpm test:harness`，模型超时及流行为用 `pnpm test:models`，持久化限制用 `pnpm test:database`，档案校验用 `pnpm test:model-settings`，窗口策略用 `pnpm test:window-state`；跨进程变化再验证真实桌面路径。

详细生命周期和接口说明分别见[运行内核](../harness/harness.md)、[模型接入](../models/models.md)、[数据库](./database.md)与[开发说明](./development.md)。这些文档解释机制，本索引负责定位数值及联动关系。

## 命令与后台任务（Windows x64 已接入；其他系统待验收）

Windows x64 的受限命令已接 MXC，当前支持常规版 PowerShell 7、CMD 和 PowerShell 5.1；商店版 PowerShell 7 在执行前拒绝。Git Bash 只在完全访问下运行，受限档位按 PowerShell 7 → CMD → PowerShell 5.1 回退。macOS/Linux 的上游沙箱机制理论上可复用，但 LimeA 尚未接入；目前缺少对应系统测试环境，命令入口保持拒绝。范围、原生测试及链接限制见[边界验证记录](../commands/sandbox.md#78-windows-mxc-接入与验证)和[跨平台验收范围](../commands/sandbox.md#6-三端支持与当前验收范围)。

2026-10-17 Windows 终端规则：Git Bash 仅完全访问，使用当前用户的直接执行通道；完全访问自动选择顺序为 Bash → PowerShell 7 → CMD → PowerShell 5.1。请求审批及自动审批跳过 Bash，含显式 Bash 偏好，按 PowerShell 7 → CMD → PowerShell 5.1 选择已检测到且通过受限验收的安装；在每条命令接纳前确定实际解释器和档位，运行中切档只影响后续工具，无候选时拒绝，不在命令失败后换方言重跑或自动升档。不再继续维护 Git Bash 受限兼容层，规则见[命令设计 §1.5.1](../commands/command-tool-design.md#151-windows-git-bash-的权限与回退)。

设置仅展示已支持且检测到的安装，7 与 5.1 分列，Bash 提示仅完全访问及受限时回退。安装检测结果保存到现有数据库，设置读取缓存，首次无缓存时探测，应用启动后后台复查，用户可手动刷新；并发检测合并，失败保留最近成功结果，不为每次打开设置重复全量探测。缓存不替代执行前核实或沙箱准入。常规页同时支持持久默认权限档位，仅新窗口与新会话继承；逐工具策略使用追加的 0010 迁移保存。探测与记录预算见下表；完整约定见[命令设计 §1.6.1](../commands/command-tool-design.md#161-终端检测与数据库缓存)。

未知执行的系统重启核对复用固定系统 PowerShell 和 `Win32_OperatingSystem.LastBootUpTime`（本次整机启动时间），查询上限 `BOOT_QUERY_TIMEOUT_MS = 5000` 毫秒、输出上限 1024 字节，后台生命周期内缓存结果；失败时不释放执行权。入口为 [windows-boot.ts](../../src/infrastructure/commands/windows-boot.ts)。恢复只确认清理，不把原执行结果写成成功。

| 限制                        | 当前值                                                                       | 定义与行为                                                                                |
| --------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 终端版本 / 商店位置探测     | 每个进程最多 4 秒；输出分别最多 8,192 / 32,768 字节                          | `shell-discovery.ts`；仅冷缓存、启动后台和手动刷新探测，并发合并；失败保留最近成功结果    |
| 终端缓存 / 工具解释器记录   | 缓存最多 64 项；单次策略解释器 JSON 最多 32,768 字节                         | `shellCatalogSchema` 与 0010；记录每条工具接纳时的策略，禁止更新已有策略                  |
| 命令文本 / 额外范围         | 12,000 字符；目录和网络主机各最多 8 项                                       | `shared/contracts/commands.ts`；拒绝空字节，额外目录必须存在，扩权单独审批                |
| 执行总时限                  | required 默认 30 分钟；有限值 1 秒至 30 分钟；detached 默认无截止            | `COMMAND_TOTAL_TIMEOUT_MS`；从进程启动计算，转后台不重置                                  |
| 前台等待                    | 默认 120 秒；0 禁止自动移交，正值 1 秒至 10 分钟                             | `COMMAND_FOREGROUND_WAIT_MS`；临时扩权时保持前台，不延长授权                              |
| 后台首输出 / 状态等待       | 0–60 秒，首输出默认 5 秒                                                     | 输入契约与 `command-service.ts`；有输出或状态变化提前返回，可取消                         |
| 停止宽限                    | 2 秒                                                                         | `COMMAND_STOP_GRACE_MS`；未能确认进程树或清理时记未知，不释放执行器                       |
| 受限宿主启动 / 管道停止等待 | 最多 15 秒 / 10 秒                                                           | `mxc-process.ts`；启动观察按 25 毫秒核对，停止未确认时终止宿主且保留未知，不据此释放租约  |
| 执行占用                    | 全应用最多 8 个，同会话最多 4 个                                             | 仓储事务原子认领；未知进程或清理失败仍阻塞，控制与输出查询不占槽位                        |
| 原始日志硬上限              | 每执行两流合计 64,000,000 字节                                               | `COMMAND_LOG_MAX_BYTES`；写前共享额度，达到上限请求停止，仅实际丢弃字节才标截断           |
| 模型结果 / 超大结果预览     | 序列化合计最多 48 KiB（49,152 字节）；预览合计最多 2,000 字符                | `COMMAND_MODEL_MAX_BYTES` / `COMMAND_PREVIEW_CHARS`；小预览取尾部，不截坏结构             |
| 日志页 / 状态尾部 / 首输出  | 最多 8,192 / 8,192 / 4,096 字节                                              | `COMMAND_PAGE_BYTES` / `COMMAND_TAIL_BYTES`；页绑定执行、流、版本和字节位置               |
| 日志保留 / 维护             | 7 天；启动及每 60 秒                                                         | `COMMAND_LOG_RETENTION_MS` 与命令服务；排除活动、未知、清理未确认、待通知和正在读取的日志 |
| 状态持久进度 / 界面刷新     | 250 毫秒 / 500 毫秒                                                          | 命令服务、任务列表与详情；原始日志直接写入，不靠轮询保证硬限额                            |
| 返回记录 / 通知批次         | 普通历史最近 1,000 条，另保留全部活跃、未知与未读失败 / 不再自动创建通知运行 | 命令仓储与结果交付表；按执行、终态版本、原运行去重                                        |

主要拒绝与核对错误：`SHELL_UNAVAILABLE`（所选解释器不可用）、`SHELL_SELECTION_MISMATCH`（旧输入试图覆盖本轮所选方言）、`PLATFORM_UNVERIFIED` / `SANDBOX_SCOPE_UNVERIFIED`（未验收通道）、`SANDBOX_SHELL_UNSUPPORTED`（受限方言未通过验证）、`SANDBOX_RESOURCES_INVALID`（资源缺失或摘要不符）、`SANDBOX_PLATFORM_UNSUPPORTED`（系统缺少必要隔离能力）、`SANDBOX_EXECUTION_FAILED`（隔离基础设施执行失败，不能单凭此码推断未启动）、`BACKGROUND_SCOPE_UNSUPPORTED`（临时扩权禁止后台）、`EXECUTOR_BUSY`（占用未释放）、`SPAWN_UNCONFIRMED` / `EXECUTION_UNKNOWN`（不能确认执行）、`JOB_NOT_FOUND`（不存在或不属于本会话）、`LOG_EXPIRED` / `LOG_IDENTITY_CHANGED` / `STALE_CURSOR`（日志清理、替换或游标失效）。其他触发条件与模型引导见[命令设计 §9.1](../commands/command-tool-design.md#91-准入错误与模型引导)。任何错误均不触发自动重放命令或扩大权限。

## 文件工具与有界模型继续调用

| 限制                                         | 当前值                                                                                                               | 所有者与影响                                                                                                                                                                                                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 每运行工具调用 / 模型步骤                    | 不设固定次数上限                                                                                                     | 内核与仓储不按次数截断，工具串行；0040 迁移将步骤序号约束放宽为非负整数，消息字节与分块限制仍然生效，历史迁移保持冻结                                                                                                                                         |
| `TOOL_MAX_INPUT_BYTES` / `toolInputMaxBytes` | Read、Glob、Grep、shell、job 为 16 KiB；Edit、Write 为 2 MiB                                                         | `shared/contracts/tools/read.ts` 与 `shared/contracts/tools/file-mutation.ts`；参数流、内核和分块仓储共用，超限截断并停止，绝不执行                                                                                                                           |
| `FILE_MUTATION_MAX_BYTES`                    | Edit / Write 内容各最多 256 KiB                                                                                      | `shared/contracts/tools/file-mutation.ts`；按 UTF-8 字节计算，控制模型传入的替换文本或完整文件内容                                                                                                                                                            |
| `READ_DEFAULT_LINES`                         | 默认与最大 2000 行                                                                                                   | 同上，`offset` 从 1 开始，最大安全整数；`file_path` 最大 4096 个字符，拒绝空字节                                                                                                                                                                              |
| `READ_MAX_RESULT_BYTES`                      | 256 KiB                                                                                                              | 同上；结果正文含行号，传入 `limit` 仍受此上限。单行过大失败，多个完整行超限保存容量截断标记及下一行位置                                                                                                                                                       |
| `READ_MAX_SCAN_BYTES`                        | 16 MiB                                                                                                               | 同上；跳过的行也计入，防止大偏移无界扫描，文件按 16 KiB 块读取                                                                                                                                                                                                |
| `READ_TIMEOUT_MS`                            | 10000 毫秒                                                                                                           | Read 与写入前版本核对共用；读取前后和分块间响应取消，不保证强制中断阻塞的底层文件系统调用                                                                                                                                                                     |
| 文件版本摘要范围                             | 最大 16 MiB                                                                                                          | `infrastructure/filesystem/file-reader.ts` 与 `file-mutation-store.ts`；超过范围的文件不能通过 Edit 或 Write 安全修改                                                                                                                                         |
| 工具结果 JSON 序列化存储                     | 最大 2 MiB                                                                                                           | `0003_read_tools.sql`；预留字符转义开销，实际返回正文仍被 256 KiB 限制，不提高模型输出预算                                                                                                                                                                    |
| 工具结果模型视图单结果上限                   | Read、Browser、子代理、MCP、插件 64 KiB；shell/job 48 KiB；Glob、Grep、WebSearch 20 KiB；WebFetch、Skill 30,000 字节 | `shared/contracts/tools/model-view.ts`；按最终 JSON 的 UTF-8 字节计，Unicode 码点安全切片；原始 ToolResult 与 SQLite 记录不变，超限时按工具结构化裁剪并附加 `modelView`（版本、省略字节、提示和回读方式）；未截断输出与旧逐字节一致                           |
| 每运行工具结果模型预算                       | 192 KiB                                                                                                              | `shared/contracts/tools/model-view.ts`；同一运行内按调用顺序累计非豁免成功文本结果；预算耗尽后新结果降级为紧凑元数据回执并附提示，旧结果不重写；图片引用、生成图片、知识、归档、Ask/PopQuiz 和团队回执豁免且不计数；轮内与历史还原共用同一纯 reducer          |
| 压力时工具结果裁剪                           | 正常视图超过 16 KiB 时裁剪到 8 KiB                                                                                   | `shared/contracts/tools/model-view.ts`；仅在达到自动压缩阈值后执行，复用按工具结构化投影与豁免集合（Skill 正文也豁免）；原始结果不变，裁剪标记持久保存在 `tool_result_model_prunes`，活跃运行与历史回放共用；裁剪后重估，低于阈值则跳过摘要/归档请求          |
| 运行步骤压缩检查点                           | 保留最近尾部（可用窗口的 16%，至少最新一个已结束步骤）后压缩更早步骤                                                 | `application/conversations/context-maintenance.ts`、`history-compaction.ts` 与 `run_step_checkpoints`；边界按完整模型步骤（助手响应、工具调用与全部结果、运行观察）选择，不拆分配对；摘要须严格小于被替换前缀才原子提交；原始消息、时间线与归档原文快照不改写 |
| Read 快照的模型可见完整性                    | 按模型视图、每运行预算、压力裁剪、外层压缩/归档边界与步骤检查点重算                                                  | `infrastructure/database/read-coverage.ts` 与 `file-mutations.ts`；被模型视图截断、预算降级、压力裁剪或被摘要/归档/检查点覆盖的 Read 视为不完整；从第 1 行连续 `Read(offset)`、每页完整可见且到达文件末尾时可授权 Write 覆盖整个文件；不新增数据库字段        |
| 工具调用标识                                 | 最大 192 个字符                                                                                                      | `tool-executions.ts` 与模型事件边界；后台执行标识独立，唯一键覆盖运行、步骤、调用                                                                                                                                                                             |
| 展开结果详情高度 / 箭头过渡                  | 320 像素 / 180 毫秒                                                                                                  | `tokens.css` 的 `--ui-tool-detail-max-height` 和 `--ui-tool-transition`；只影响阅读，减少动画偏好关闭过渡                                                                                                                                                     |
| 工具手工折叠偏好                             | 最近 256 个执行                                                                                                      | `tools/tool-layout.tsx` 的 `TOOL_PREFERENCE_LIMIT`；虚拟列表卸载后恢复手工选择，状态更新不覆盖选择，随消息列表卸载释放                                                                                                                                        |
| 整轮执行过程手工折叠偏好                     | 最近 256 条助手消息                                                                                                  | `assistant-message.tsx` 的 `PROCESS_PREFERENCE_LIMIT`；只保存当前消息列表的阅读选择，不写入运行状态；箭头过渡由 `tokens.css` 的 `--ui-process-transition` 控制，默认 180 毫秒                                                                                 |

[文件工具预览](../../src/harness/tools/builtin/file-mutations.ts)调用 [Rust 差异模块](../../native/file-diff/src/lib.rs)，异步任务的计算预算为 200 毫秒。预览最多 120 行、4,000 字节，每行最多 512 个 UTF-16（16 位字符编码）码元。超时或资源不足时省略预览和统计，写入仍需通过取消和版本检查。成功工具结果随原统计保存，界面不重新读取文件计算历史差异。

[文件改动卡片和审查](../../src/infrastructure/database/file-changes.ts)在数据库线程按文件比较，每次预算 500 毫秒。卡片只取统计，审查最多展示 2,000 行、256 KiB（千字节）的差异文本，截断不影响整份统计。计算失败时沿用 `diff-failed`。单侧输入至多 262,144 行，足以覆盖全为空行的 256 KiB 快照。原文件较大且超过该行数时，工具省略可选预览。差异路径回溯最多保留 1,048,576 个匹配段，段记录合计最多 16 MiB（兆字节）。

正文与可见推理仍共用整次运行的 1 MiB；工具参数与结果使用独立限额。模型视图的 64 KiB 单结果上限与 192 KiB 每运行预算只约束送入模型的内容，不改变原始结果、界面详情或历史加载的 256000 字节预算；历史请求的 256000 字节预算计入工具调用和模型可见的已保存结果，调用／结果成组保留或舍弃。完整工具结果不装进消息订阅缓冲，详情按标识单独读取。模型步骤的用户设定时限独立于文件读取期限与运行次数上限。

## 搜索工具

常量位于 `shared/contracts/tools/search.ts`，实现见 [Glob / Grep 方案](../workspace/search-tools-design.md)。两种工具不设每运行调用次数上限，单次搜索的资源限制保持不变。

| 限制                                                        | 当前值             | 语义                                                                                           |
| ----------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| `GLOB_MAX_VISITED_ENTRIES`                                  | 50,000 个          | 模式匹配前计数，含文件、目录、链接；VCS 目录内部不扫描。触限表示扫描不完整，仅对已访问范围排序 |
| `GLOB_MAX_RESULTS`                                          | 100 个             | mtime 降序，同时间按路径；只保留有界候选                                                       |
| `SEARCH_TIMEOUT_MS`                                         | 30,000 毫秒        | 初始化与搜索共用截止；超时有可用部分结果则明确截断，否则报错；取消不触发兜底                   |
| `SEARCH_MAX_RESULT_BYTES`                                   | 20 KiB             | 完整 JSON，计入元数据、路径和转义；同时满足现有 30,000 字节检查                                |
| `GREP_DEFAULT_LIMIT` / `GREP_MAX_LIMIT` / `GREP_MAX_OFFSET` | 100 / 250 / 10,000 | 按文件、内容行或文件计数条目分页；上下文行也计数                                               |
| Grep 上下文                                                 | 每侧最多 3 行      | 仅内容模式                                                                                     |
| 模式 / 路径字符数                                           | 2048 / 4096        | 拒绝 NUL、非法代理项；文件模式不能为绝对路径或包含 `..` 片段                                   |
| 原始 Grep JSON 事件                                         | 256 KiB            | 增量解析，超长事件触发字节截断；不保存无界输出                                                 |
| Grep 标准错误摘要                                           | 4096 字符          | 不直接展示原始进程错误给模型                                                                   |
| Grep 强制终止等待                                           | 500 毫秒           | 先停止，再强制终止；等待进程 close 后才结束工具                                                |
| 本地取消清理验收                                            | 1000 毫秒以内      | 固定样本实测目标，不承诺任意阻塞文件系统操作的普遍上限                                         |

正式引擎为固定 `@vscode/ripgrep@1.18.0`；WASM 候选因自动扩大预开放路径而未通过源码契约，不引入脚本兜底。缺失或校验失败返回 `search-engine-unavailable`。Glob 包含隐藏和 gitignored 文件；Grep 包含隐藏、遵守项目 ignore，二者都排除 VCS 元数据与符号链接。

## 图片路径读取

限制定义在 `shared/contracts/tools/image-read.ts`；路径授权复用文件工具权限服务，快照保存在应用数据目录。普通历史和工具结果保存引用，每次模型请求还原未被省略的历史图片；超限时持久记录最老图片的省略决定，返回明确占位提示，重新读取可恢复该图片。

| 限制                    |                                                        当前值 | 语义                                                                                                |
| ----------------------- | ------------------------------------------------------------: | --------------------------------------------------------------------------------------------------- |
| 单张源图片              |                           20 MiB、6400 万像素、单边 8192 像素 | 来源拒绝上限；先完整解码再保存规范化副本                                                            |
| 规范化                  |                            2048 × 2048 总像素、4 MiB 编码目标 | 保留方向、透明度；干净小图可原样保存                                                                |
| 普通接口请求            |                       单图 1 MiB 编码目标、总计 20 MiB 编码后 | 没有统一四张限制，按实际请求版本裁剪                                                                |
| DeepSeek Anthropic 请求 |                 单图 2 MiB 目标、文件模式 128 MiB、600 次出现 | 上传失败整批回退 20 MiB 编码后预算；数量按 20 张、文件字节按 64 MiB、内联按 10 MiB 步幅省略最老前缀 |
| 原生处理并行            |                                                          2 项 | 限制同一服务实例同时解码与压缩的数量                                                                |
| 上传解析                |                        每张 60 秒，复用期七天、提前一小时刷新 | 凭据作用域内持久缓存，未知上传不在启动时补传                                                        |
| 远端修复                | 过期标识最多重发一次；配额清理最多 100 个已知旧文件后重传一次 | 不清理其他凭据或未由本应用记录的文件                                                                |
| 图片读取期限            |                                                   10,000 毫秒 | 支持取消，底层文件系统调用不保证强制中断                                                            |
| 图片路径                |                                                     4096 字符 | 拒绝空字节与无效代理项                                                                              |
| 文件类型                |                                          JPEG、PNG、WebP、GIF | 文件头筛选和完整解码；规范化及请求版本使用缩放压缩                                                  |

预算常量和接口策略见 `shared/contracts/image-policy.ts`。内联按 `4 × ceil(bytes / 3)` 计量图片编码内容，不以原始文件大小代替。后续输入框附件入口的一条用户消息 20 张／200 MiB 是准入规则，当前路径工具每次读取一张，未接入该消息入口。

## 网页抓取

WebFetch 一次只读取一个明确 URL，不递归发现或访问其他页面。具体网络与解析边界见[网页抓取说明](../web/web-fetch.md)。

| 限制                          |             当前值 | 语义                                                      |
| ----------------------------- | -----------------: | --------------------------------------------------------- |
| `WEB_FETCH_TIMEOUT_MS`        |        20,000 毫秒 | DNS 解析与请求共用的截止时间；取消会中止当前请求          |
| `WEB_FETCH_MAX_BODY_BYTES`    |              2 MiB | 响应体读取上限；超出后停止读取并标记截断                  |
| `WEB_FETCH_MAX_CONTENT_BYTES` |             12 KiB | 提取正文的 UTF-8 字节上限；工具 JSON 仍受 30,000 字节限制 |
| `WEB_FETCH_MAX_REDIRECTS`     |               5 次 | 只跟随同源跳转；跨源只返回目标地址，后续调用单独授权      |
| 网络授权                      | 当前运行、精确来源 | 受限档位首次访问站点需审批；完全访问跳过逐次审批          |

## 联网搜索

| 项目         | 上限或行为                                                                                         | 实现位置                                                               |
| ------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 查询         | 1,024 字符且不超过 4 KiB UTF-8                                                                     | `shared/contracts/tools/web-search.ts`                                 |
| 来源条数     | 默认 5，最多 10                                                                                    | 同上；宿主再次校验                                                     |
| 请求         | 每调用最多一次 JSON POST，零自动重试，不跟随跳转                                                   | `infrastructure/web/search-http.ts`                                    |
| 截止与响应   | 20 秒，包含密钥解析与 DNS；响应 1 MiB                                                              | 搜索服务与网络适配共同执行                                             |
| 工具结果     | 20 KiB UTF-8，包含 JSON 转义与来源元数据                                                           | 公共结果契约；先缩摘要，再移除尾部来源                                 |
| 字段         | 标题 512、网址 2,048、摘要 1,600 字符                                                              | 公共结果契约；不截断网址                                               |
| 插件产物     | 最多 5,000 条目录项，目录或解压总量 40 MiB，单文件 32 MiB，版本 1 清单 16 KiB、版本 2 清单 256 KiB | `PLUGIN_PACKAGE_LIMITS`，`plugins/backend/plugin-host.ts`              |
| 插件市场下载 | 安装包压缩大小最多 32 MiB                                                                          | `PACKAGE_DOWNLOAD_LIMIT`，`backend/bootstrap/plugin-market-service.ts` |
| 原生观察     | 每消息最多 100 条，计入消息总输出与分块上限                                                        | `harness/core/run-output.ts`                                           |

第三方搜索沿用本地工具调度，不设每运行调用次数上限。原生搜索由供应商执行，其内部调用次数与供应商限制单独统计，不冒充本地调用。来源错误不跨服务重试；重启不补发未知搜索。

原生搜索的历史来源元数据每条助手消息最多保留 10 条、8 KiB，仍计入现有历史总预算；不伪造本地工具调用来回放原生搜索。

## 语音渠道与面板

| 项目                           | 当前上限或行为                                                     | 实现位置                                              |
| ------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------- |
| 插件生命周期                   | 单插件检查、导入和初始化共用 5 秒；清理 5 秒；启动装载总预算 10 秒 | `plugins/backend/plugin-host.ts` 与搜索服务共用装载器 |
| 合成、上传、复刻和有副作用动作 | 所有渠道共用 1 槽，标准操作 60 秒，专属动作可收紧                  | `application/speech/speech-service.ts`                |
| 音色、模型列表及只读扫描       | 独立 1 槽，可与合成并行；同作用域音色刷新合并                      | 同上                                                  |
| 朗读文字                       | 8000 字符                                                          | `shared/contracts/speech.ts`                          |
| 音频                           | 流式累计和完整结果分别最多 16 MiB，不重复相加                      | 宿主检查后才跨进程发送；MP3 流式，WAV 完整播放        |
| 缓存                           | 总量 256 MiB，优先清理最久未使用项                                 | 语音服务与数据库索引                                  |
| 音色查询                       | 5000 项、4 MiB、30 秒                                              | 结果校验后整体事务替换，失败保留旧列表                |
| 已选择参考文件                 | 20 MiB，引用绑定渠道并持久保存，使用前重新检查文件                 | 文件选择桥接与语音服务                                |
| 单渠道字段                     | 64 项、描述整体 128 KiB                                            | `shared/contracts/speech-channels.ts`                 |
| 普通配置                       | 64 KiB；有界 JSON                                                  | 同上                                                  |
| 凭据                           | 每配置最多 16 槽，每槽输入最多 8192 字符                           | 主进程加密，读取仅返回是否已设置                      |
| 专属动作                       | 输入最多 64 KiB、输出最多 4 MiB、期限最多 60 秒，按声明收紧        | 注册和执行均校验                                      |
| 动作进度                       | 最多 64 条，每条文案最多 512 字符，比例 0 至 1                     | 转发前收紧，卸载取消自己的订阅                        |
| 持久请求快照                   | 最多 256 KiB，包含普通参数与身份，不含明文凭据                     | `infrastructure/database/speech.ts`                   |

资源协议只提供已启用且摘要匹配的声明资源，拒绝后台入口、目录遍历及符号链接。影子树封装面板样式，不构成恶意代码沙箱。取消和失败不自动重试；重启把未确认任务标为未知。

## Ask（询问）工具

| 项目           | 当前值                     | 定义与行为                                                                 |
| -------------- | -------------------------- | -------------------------------------------------------------------------- |
| 每批问题       | 1–4 题                     | `shared/contracts/tools/ask.ts`；单题标识最多 64 字符且批内唯一            |
| 选择题选项     | 每题 2–8 项                | 单选或多选；开放题不带选项。推荐标记去除后的标签须非空且唯一               |
| 题面与标题     | 1000 / 40 字符             | 模型文本不由界面翻译或改写                                                 |
| 选项标签与说明 | 200 / 400 字符             | 英文推荐后缀大小写不敏感，卡片与答案校验使用同一规范标签                   |
| 每题补充答案   | 2000 字符                  | 非空白；单选与选项互斥，多选可并存，开放题作为唯一答案                     |
| 原始参数字节   | 256 KiB（262144 字节）     | `ASK_INPUT_MAX_BYTES`，输入流、消息分块落库、完整参数解析与界面校验共用    |
| 成功结果字节   | 128 KiB（131072 字节）     | `ASK_RESULT_MAX_BYTES`，提交前、工具结果落库及历史回放均检查完整序列化大小 |
| 回答时限       | 默认不限时                 | 可选 30 秒、60 秒、2/5/10 分钟；创建时快照，设置不追溯                     |
| 设置宿主请求   | 最多 5 秒                  | 读取设置的通信时限，与回答时限不同；失败不降级成无限等待                   |
| 卡片读取       | 每 500 毫秒，最多返回 4 批 | 每会话串行运行，正常同时只有一批进入等待；不驱动后台超时或重放工具         |

Ask 不设每运行调用次数上限，等待用户、取消和恢复语义保持不变。完整结果可存在展示事件或历史快照中，正文的 1 MiB 预算不等于所有工具结果的合计容量；继续遵守现有分页和展示缓冲上限。接口、恢复与验证入口见 [Ask 工具说明](../harness/ask-tool.md)。

## 浏览器语义读取与观察保留

浏览器控制状态查询的通信时限为 2 秒，失败仅降级状态提示，不撤销控制；实际浏览器操作通信时限仍为 30 秒，超时保留撤销与结果未知规则。实现见 [browser-host-port.ts](../../src/backend/bootstrap/browser-host-port.ts)。

实现位置：[browser-reading-cache.ts](../../src/main/browser/browser-reading-cache.ts)、[browser-reading.ts](../../src/main/browser/browser-reading.ts)、[browser-page.ts](../../src/main/browser/browser-page.ts)。

| 项目            | 当前限制                                                                | 耗尽与恢复                                                                                                                                                                      |
| --------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 每页观察数量    | 最多 3 份，包括当前观察                                                 | 新采集使旧观察只读，超限淘汰最早采集项；读取不改变顺序                                                                                                                          |
| 每页保留数据    | 序列化后合计 3 MiB，含潜在引用列表                                      | 先淘汰旧项；单份超限明确拒绝，不保存半份；不是进程堆内存上限                                                                                                                    |
| 观察有效期      | 从采集起 5 分钟                                                         | 访问时检查，续读不续期；失效后重新读取和定位，不套用旧引用或偏移                                                                                                                |
| 采集范围        | 32 帧、5,000 个保留节点、250,000 个内容字符、10,000 个遍历节点、深度 40 | `limitations` 明示；超出采集范围的内容不能靠分页恢复                                                                                                                            |
| 概览 / 详细输出 | 约 12 / 24 KB 转义后字节预算；默认 60 / 40 项，单页最多 100 项          | 返回完整条目及下一偏移；必要祖先保留，长字段按每段最多 1,000 字符分段；模型视图另有 64 KiB 结构化上限，保留 `page` 与观察元数据并在有效观察内提示按偏移续读，失效时提示重新读取 |
| 语义筛选        | 最多 16 个角色，每个最多 64 字符；名称子串最多 200 字符                 | 角色精确匹配取并集，与名称条件取交集；均不区分大小写                                                                                                                            |

只有当前观察可以供交互和样式检查使用；旧观察仅供读取。导航、动作、检查、视口变化、权限收回及控制丢失会清空全部观察。缓存不持久化，已返回内容沿用工具记录持久保存；重启后不能续读旧观察。详见 [会话浏览器](../web/browser-control.md)。

## 子代理

- 仅 Work 开放；单层委派，定时任务与命令通知续跑不委派。
- Research and analysis / Quality review 默认开放读取、读图、文件与内容搜索、两种联网工具及技能；General assistant 另开放浏览器、写入、编辑和命令工具。子代理不开放 Ask、Todo，补充信息需求通过最终回报交给主代理，待办由主代理统一维护。
- 保留 3 个内置预设，最多添加 32 个本地全局自定义子代理；名称最多 80 字符，简短描述最多 240 字符，任务指导最多 4,000 字符。主代理只接收目录摘要，完整指导进入被委派子代理；工具定义保持稳定。删除预设保留已接纳任务和历史，阻止新委派及完成后的续接。
- 全局并发默认 3，可设 1–8；大于 1 时保留一个只读任务名额。活动队列最多 64 项，每个运行最多 64 条未消费补充事件。
- 任务、背景和补充要求分别最多 16000 字符；可引用最多 4 条已经完成的主会话消息，引用正文合计最多 16000 字符。
- 创建工具参数最多 256 KiB，补充工具参数最多 128 KiB，覆盖合法中文和 JSON 转义；其余子代理工具沿用通用 16 KiB 参数上限。
- 结果通知保留最后 16000 字符，完整消息保留在内部会话。GetAgent 单次最多 32 项，状态列表最多 200 项，优先保留活跃项，详情每页 30 条消息；不限制整轮模型调用次数。模型视图对单次子代理结果设 64 KiB 上限，保留任务标识、状态与模型字段并裁剪结果正文，提示用 `SendAgent` 获取更窄摘要。
- WaitAgents 无超时参数，无定时空结果；必须单独调用。界面状态与详情元数据每 1.5 秒核对；右栏正文复用主聊天的快照与流式订阅，隐藏时释放订阅，重新显示后补齐记录。这些展示操作不会触发模型调用或停止任务。
- 文件写入保留既有协调；同工作区命令活跃时阻止专用写入，未知清理状态保守阻塞。shell 支持有界多进程，不保证共享文件写入隔离；不循环重试。子代理只允许前台命令，不自动转后台。
- 不修改任何已发布迁移；主库新增 0043_subagents 和 0044_subagent_event_positions，插件 1000 起号保持不变。
