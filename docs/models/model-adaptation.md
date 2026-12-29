# 多模型适配

LimeA 用同一套会话、工具与运行内核对接多家供应商的模型。本文说明供应商、协议与模型之间的差异分别由哪一层处理，以及新增渠道或发现新差异时该改哪里。模型目录的使用、配置字段和单次调用见[模型目录与单次调用](./models.md)，重试与错误详情见[模型请求重试与响应详情](./model-retry.md)。

## 支持的接口

| 协议                                     | 适配包                             | 典型用途                                 |
| ---------------------------------------- | ---------------------------------- | ---------------------------------------- |
| Chat Completions（聊天补全协议）         | `@ai-sdk/openai-compatible`        | 多数兼容 OpenAI 接口的渠道与本地服务     |
| Anthropic Messages（Anthropic 消息协议） | `@ai-sdk/anthropic`                | Anthropic 官方渠道及提供该协议入口的厂商 |
| Responses（OpenAI 响应协议）             | `@ai-sdk/openai` 的 `.responses()` | OpenAI 及提供 Responses 入口的厂商       |

协议按模型档案保存，同一档案内的模型共用连接。新建档案时，聚合平台默认用 Chat Completions，Anthropic 官方渠道默认用 Anthropic Messages，其余渠道优先 Responses，目录没有 Responses 地址时回落 Chat Completions；已有档案保留保存的协议，旧配置缺省按 Chat Completions 处理，不按渠道猜测或自动切换协议。规则在 [supported-providers.ts](../../src/integrations/models/supported-providers.ts)。

聊天历史以 AI SDK（模型调用开发工具包）的统一消息格式保存和组装，切换档案、模型或协议后，普通角色与正文可以继续对话。厂商私有的推理签名和加密块不进入持久内容，也不回放到后续轮次。

## 分层原则

差异按“事实、编码、收紧”三层处理，每层只做自己的事：

1. **模型目录提供事实。** `packages/model-catalog` 记录渠道、协议根地址、模型上限、推理档位、能否关闭思考、温度与输入模态等结论。事实有误时改目录数据并重新生成，不在应用代码里另存一份名单。规则见该包的 `AGENT.md`。
2. **AI SDK 负责协议编解码。** 请求编码、流式解析、工具调用格式和错误包装都交给三个适配包。标准兼容的渠道共用同一个协议适配器，不按厂商编号设白名单。
3. **LimeA 只做必要的参数适配与能力收紧。** 适配层位于 `src/integrations/models/`，只处理 SDK 尚未覆盖、且已核实的厂商差异；不接管连接、认证、消息编码或响应解析。官方明确不支持而目录尚未纠正的结论，由适配层收紧，例如把不能关闭思考的模型标为不可关闭。

适配器能编码某个参数，不等于渠道支持它。模型工厂合并目录结论与适配器能力时，渠道侧为未知的能力保持未知，不因编码测试通过而提升为已支持。

## 适配点

以下都在 [src/integrations/models/](../../src/integrations/models/)，由 [model-driver.ts](../../src/backend/bootstrap/model-driver.ts) 在每次运行前组合。

| 位置                                                                                                                               | 处理的差异                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [model-factory.ts](../../src/integrations/models/model-factory.ts)                                                                 | 按档案协议创建对应适配器；校验接口地址与输出上限，目录明确不支持温度时省略该参数；Responses 固定 `store: false`；托管联网搜索只在用户显式开启且协议有对应工具格式时注册                                                  |
| [prompt-cache.ts](../../src/integrations/models/prompt-cache.ts)                                                                   | Anthropic 官方渠道只缓存显式标记的前缀；模型工厂只在提示缓存开关开启、官方渠道且使用目录地址时声明支持，驱动把断点放在每步运行时提示之前的最后一条消息上。开关默认关闭，见[提示缓存接入设计](./prompt-caching-design.md) |
| [reasoning-toggles.ts](../../src/integrations/models/reasoning-toggles.ts)                                                         | 思考开关在各厂商、各协议上的字段和默认值，例如 `thinking.type`、`reasoning.effort`、百炼 Chat 的 `enable_thinking`、Gemma 自托管服务的 `chat_template_kwargs`                                                            |
| [reasoning-request.ts](../../src/integrations/models/reasoning-request.ts)                                                         | 把已校验的推理档位或开关补入 SDK 编码后的请求；只合并推理字段，不改地址、认证、消息与响应解析                                                                                                                            |
| [responses-reasoning.ts](../../src/integrations/models/responses-reasoning.ts)                                                     | DeepSeek、MiniMax 的 Responses 接口返回原始思考正文，SDK 只读取摘要事件；这里把原始思考事件改写为摘要事件，其余事件原样交给 SDK                                                                                          |
| [deepseek-image-files.ts](../../src/integrations/models/deepseek-image-files.ts)                                                   | DeepSeek 的 Anthropic Messages 入口按文件上传图片；本地只负责凭据作用域、持久缓存、过期与有限修复，上传与编码复用 SDK                                                                                                    |
| [model-failure.ts](../../src/integrations/models/model-failure.ts)、[text-stream.ts](../../src/integrations/models/text-stream.ts) | 从不同厂商的错误结构中提取状态码、错误码、请求编号与重试等待时间并归类；脱敏后只保留有界摘要，不把原始错误正文、请求体或凭据传给界面                                                                                     |

[model-driver.ts](../../src/backend/bootstrap/model-driver.ts) 另处理一处协议差异：Anthropic SDK 会把思考预算加到 `max_tokens` 上，驱动把最终请求压回用户的输出预算。

推理强度的菜单来源、自动与关闭的语义，以及用户自定义推理映射的规则，见[聊天推理强度](./models.md#聊天推理强度)；自定义映射的字段与上限见[运行限制与默认值](../development/runtime-limits.md)。

### 当前的厂商差异

| 厂商                | 差异                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| MiniMax             | M3 在三个协议上的开关字段与默认值各不相同；M2 系列与 M3.1-Flash-Preview 官方不能关闭思考，应用收紧目录结论；M4 与 M4-Highspeed 只能调档位、不能关闭（目录规则结论）；托管的 DeepSeek-Flash 档位与开关并存，默认 Responses 协议下不提供关闭入口；Responses 返回原始思考正文；工具参数顶层是联合 schema（`oneOf` / `anyOf` 且无 `type`）时会被判为参数错误，适配层补 `type: object` 后再发送 |
| 字节火山方舟        | Responses 用 `minimal` 关闭思考；托管的 MiniMax M3 在 Chat 与 Anthropic 协议上保留 `adaptive`                                                                                                                                                                                                                                                                                              |
| 千问 AI、阿里云百炼 | 具有开关的模型在 Chat 使用 `enable_thinking`，旧版 Qwen 别名及部分 omni、vl 模型默认关闭                                                                                                                                                                                                                                                                                                   |
| 小米、智谱、Kimi    | Responses 用 `reasoning.effort`，其他协议用 `thinking.type`                                                                                                                                                                                                                                                                                                                                |
| Meta                | [三种协议](https://dev.meta.ai/docs/protocols)共用 `https://api.meta.ai/v1`。官方 [Messages](https://dev.meta.ai/docs/protocols/messages) 入口使用 Bearer 令牌认证，推理仅开放 low、medium、high、xhigh。自定义 Messages 网关沿用 `x-api-key`。Muse 支持[推理档位](https://dev.meta.ai/docs/reasoning)，不能关闭推理。                                                                     |
| 聚合平台            | 预设来自[聚合渠道规则](../../packages/model-catalog/data/vendors/aggregators.ts)。OpenRouter、硅基流动中国站和 302.AI 的官方 Messages 地址使用 Bearer，其他平台与自定义 Messages 地址沿用 `x-api-key`。推理档位以各平台自己的模型记录为准。                                                                                                                                                |
| Google              | Gemma 4 在自托管的 Chat Completions 服务上通过模板参数控制思考，需要自定义接口地址                                                                                                                                                                                                                                                                                                         |
| DeepSeek            | Responses 返回原始思考正文；Anthropic 协议的图片按文件上传；工具选择 `none` 的结论保持未知                                                                                                                                                                                                                                                                                                 |
| Anthropic           | 官方渠道的提示缓存需要显式断点；兼容该协议的其他厂商与自定义地址不加标记，逐个实测后再开放                                                                                                                                                                                                                                                                                                 |

OpenCode 的 [Zen 按量付费渠道](https://opencode.ai/docs/console/models/) 使用 `/inference`，[Go 套餐](https://opencode.ai/docs/console/go/) 使用 `/inference/go`。只向[当前渠道的官方协议地址](https://opencode.ai/docs/console/harnesses)发送 `User-Agent: LimeA` 和 `x-opencode-session`。适配器用带渠道前缀的本地会话标识计算 SHA-256 摘要，截取前 32 个十六进制字符作为路由标识主体，同一渠道跨轮和重试保持一致，Zen 和 Go 各自独立。自定义地址和跨渠道地址不附加这两个请求头。独立任务使用随机标识，在同一任务重试时复用。凭据和档案不保存路由标识。

MiniMax 托管的 DeepSeek-Flash 在 Anthropic 兼容端点上按 SDK 约定发送 `output_config.effort`，该端点是否接受这个字段尚待实测；需要确认时用 `pnpm smoke:models` 走一遍。

## 新增渠道或差异时

1. **先确认是不是事实问题。** 地址、上限、档位、能否关闭思考等结论有误或缺失，在 `packages/model-catalog/data` 修改，运行 `pnpm build:model-catalog` 重新生成，不手改 `src/generated/catalog.ts`。
2. **渠道兼容标准协议时不写代码。** 目录登记协议根地址后，模型工厂按档案协议选用已有适配器。
3. **确有协议差异时，在 `src/integrations/models/` 加最小适配。** 优先升级已有 AI SDK 适配包；仍不覆盖时，按渠道、模型与协议限定适用范围，只改需要改的字段或事件，其他内容交回 SDK。适配依据写在代码注释里，并在本文的厂商差异表中补一行。
4. **不在内核或界面里判断厂商。** 运行内核只消费正文、可见推理与终态；界面只读取目录事实与适配层给出的选项。
5. **补测试。** 用模拟请求核对实际发送的字段和解析结果，覆盖开关的开启、关闭与默认值，以及不适用的协议不受影响。

## 验证

| 范围                         | 命令                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------- |
| 模型工厂、协议编码与流式解析 | `pnpm test:models`                                                              |
| 推理档位、开关与自定义映射   | `pnpm test:harness:core`                                                        |
| 错误归类与重试               | `pnpm test:model-retry`                                                         |
| DeepSeek 图片文件            | `pnpm test:images`                                                              |
| 托管联网搜索                 | `pnpm test:web-search`                                                          |
| 真实接口                     | `pnpm smoke:models`，配置方式见[真实接口验证入口](./models.md#真实接口验证入口) |

改动目录数据后，再按[模型目录的维护与升级](./models.md#维护与升级)复查应用。
