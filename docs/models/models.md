# 模型目录与单次调用

模型目录在本仓库的 `packages/model-catalog` 内维护，包名仍为 `@limea/model-catalog`。应用通过包名引用公开入口；规则、生成脚本、快照校验和目录测试都随包提交，不再跨仓库同步，也不复制第二份源码。

当前快照 `2026-12-29+824c0e55+meta.29d93638+aggregators.29d93638+opencode-go.29d93638+opencode.29d93638` 包含 41 个渠道、257 个模型、1114 条渠道调用记录。过滤非语言模型及已弃用、已退役的记录后，可选项为 976 条。各渠道的协议根地址仍表示原样交给对应 AI SDK 适配器的 baseURL，不自行追加协议路径。`pnpm build:model-catalog` 把 `packages/model-catalog/src` 编译到该包的 `dist`，`dev`、`typecheck`、`build` 会先执行这一步；运行时不读取源码目录，也不在启动阶段刷新 models.dev（模型元数据来源）。

上游数据变化时在该包内重新生成：`pnpm --filter @limea/model-catalog refresh:catalog` 更新快照，`validate` 校验，再随应用一起复查。被移除的旧档案项保留其参数和凭据，仍可读取、移除或替换；不会自动选用其他模型，目录已不存在的调用不能发送。

`src/integrations/models/index.ts` 提供目录查询和模型工厂入口。工厂统一接通 Chat Completions（聊天补全协议）、Anthropic Messages（Anthropic 消息协议）和 Responses（响应协议）。新建档案时，聚合平台默认用 Chat Completions，Anthropic 官方渠道用 Anthropic Messages，其余渠道优先 Responses。目录没有 Responses 地址的渠道（如 Google、部分阿里与火山套餐）回落 Chat Completions。已有档案保留保存的协议，不随默认值切换。按档案保存的协议选择适配器，不以厂商编号或目录默认 SDK 包名设置调用白名单；标准兼容的渠道共用协议适配器。

请求编码与响应解析复用 AI SDK（模型调用开发工具包）的供应商适配包，配置校验使用 Zod（运行时数据校验库）。Chat Completions 使用 [`@ai-sdk/openai-compatible`](https://ai-sdk.dev/providers/openai-compatible-providers)，Anthropic Messages 使用 [`@ai-sdk/anthropic`](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic)，Responses 使用 [`@ai-sdk/openai` 的 `.responses()`](https://ai-sdk.dev/providers/ai-sdk-providers/openai)。这些是 AI SDK 项目的适配包；OpenAI 的 `openai` 和 Anthropic 的 `@anthropic-ai/sdk` 保留为未来原生能力选项，当前未安装。

## 使用边界

调用方向 `createModelBinding` 显式传入以下配置：

| 配置           | 用途                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| `offeringId`   | 从目录选出的渠道调用记录 ID，不使用模型本体 ID 代替                                                          |
| `apiKey`       | 调用方提供的密钥；工厂不读环境变量、不保存密钥                                                               |
| `baseURL`      | 可选接口根地址，缺省只取目录同协议的 `protocolBaseURLs`；保留自定义路径，支持本地 HTTP（超文本传输协议）入口 |
| `protocol`     | 调用协议：`chat-completions`、`anthropic`、`responses`；省略时兼容旧聊天补全配置，不自动降级或切换协议       |
| `settings`     | 可选 `temperature` 和 `maxOutputTokens`；已知输出上限参与校验，明确不支持温度时省略该参数                    |
| `userDisabled` | 用户关闭的能力，只影响当前绑定，不修改目录或其他实例                                                         |

工厂返回 AI SDK 模型、有效能力、协议标识及调用设置。模型创建不发请求，调用设置由流式驱动传入 AI SDK。模型对象留在后台接入层，不进入界面或进程通信契约。每个绑定独立捕获地址与凭据，不维护全局可变配置。

接口地址优先使用档案自定义值，再读取目录中所选协议的根地址；缺省时返回定位到 `baseURL` 的配置错误，不回退到其他协议的 `apiBase`。三个协议的后缀交给适配器追加；Anthropic 根地址按维护包约定包含所需版本路径，SDK 仅追加 `/messages`，界面预览遵循同一规则。

桌面版的模型请求使用 Electron（桌面应用框架）的网络接口，自动遵循操作系统的代理及绕过规则。只要系统代理能访问模型服务，就无需开启 TUN（虚拟网卡隧道）。模型接口根地址应直接指向服务端点，桌面版拒绝自动重定向，以免将模型密钥转发给其他站点。

聊天历史从本地仓储组装成 `ModelMessage`（统一模型消息格式），三个适配器分别编码为目标协议，输出统一交给 `streamModelText` 和运行内核。普通角色与正文可以切换协议继续对话；厂商专属推理签名等数据后续按目标协议处理；Anthropic 官方渠道的缓存标记只在请求时由驱动加入，不写入历史，见[提示缓存接入设计](./prompt-caching-design.md)。Responses 固定 `store: false`，每次发送本地历史，不依赖供应商保存的会话或上一响应编号。

接口根地址不能携带用户名、密码、查询参数或片段，凭据经独立字段注入。配置错误使用 `ModelConfigurationError` 的 `code` 与 `fields` 定位，不携带原始值。流式错误传固定错误码、可选 HTTP 状态，以及结束时已知的标准／有界原始结束原因和规范用量，不转发原始异常、响应正文、请求体或供应商元数据；后续界面按错误码提供翻译。

## 能力声明

目录的“支持”与当前适配器实现分别记录，由目录解析器合并；工厂进一步保持渠道的未知结论，适配器可以表达某个参数不等于实际渠道支持。工厂目前声明文本流式、推理选项、工具调用及四种工具选择的编码能力，包括 `auto`（自动选择）、`required`（必须调用）、`none`（禁止调用）与指定工具；参数编码与解析通过模拟请求验证。DeepSeek 渠道的工具 `none` 结论仍为 `unknown`（未知），不会因编码测试通过而提升为已支持。尚未声明的并行工具、工具参数流式等能力同样保持未知。Responses 与 Anthropic Messages 协议的模型可由用户显式尝试启用厂商托管搜索；目录支持结论不限制开关，也不保证服务端可用。其他结构化模式与厂商托管工具仍未开放。

有效能力用于执行驱动选择请求方式，不授予工具权限，也不自动移除请求中的工具。当前 Harness（智能体执行内核）通过流式驱动消费文本调用能力，工具调度留待后续接入；模型工厂不包含循环、工具执行、会话保存或中断恢复。

## 单次流式调用

`streamModelText({ binding, messages, instructions?, signal?, timeoutMs? })` 使用 AI SDK 的 `streamText` 与 `result.stream`，返回异步事件迭代器。消息复用 SDK 的 `ModelMessage`，协议与 UTF-8（字符编码）分片解析交给供应商包；LimeA 只转换需要的事件。该接口由后台驱动消费，运行内核再通过受限桥接发送业务事件给界面。[AI SDK 文本生成说明](https://ai-sdk.dev/docs/ai-sdk-core/generating-text)

| 事件                                                  | 含义                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| `start`                                               | 调用开始，不表示供应商已接受请求                                     |
| `text-start`、`text-delta`、`text-end`                | 正文边界、增量 `delta`；`id` 关联同一块内容                          |
| `reasoning-start`、`reasoning-delta`、`reasoning-end` | 供应商实际返回的推理文字；不启用或假定模型的推理模式                 |
| `finish`                                              | 正常终止，保留 `stop`、`length`、`content-filter` 结束原因和规范用量 |
| `aborted`                                             | 用户取消 `cancelled` 或总时限到期 `timeout`                          |
| `error`                                               | 配置、请求、响应或未开放输出失败，使用固定错误码                     |

完整消费时只返回一个终态；已收到的增量随后可以以失败或取消结束，不因此丢弃，也不将部分输出标成完成。用量缺失保持 `null`，不当作零用量；具体明细采用 SDK 的规范结果。内容块 ID 只用于这次请求，不代替业务运行 ID。

AI SDK 7.0.171 对部分缺少协议终态的响应返回 `interrupted`（响应中断）。适配层将它映射为 `invalid-response`（无效响应）错误，并保留结束原因和用量；完整工具参数或可解析的结构化正文不能证明请求成功。本步本地工具不执行、插件私有请求拒绝结果，命令行验证返回失败退出码。无临时故障证据的中断不自动重试，取消与超时优先，详见[模型请求重试与响应详情](./model-retry.md)。

单次适配调用默认总时限为 60 秒，覆盖连接和读取；正式聊天使用偏好设置中的时限，默认 5 分钟，同一步所有尝试及等待共享截止。用户可以设置零至五次自动重试，默认两次，配置在新运行开始时固定。调用方可传取消信号；开始前已取消不发请求，提前退出迭代也会终止网络请求。SDK 内置请求重试设为零，流重试通过省略 streamRetries 关闭，后台驱动另复用公开退避函数，准入与事实由内核裁决，详见[模型请求重试与响应详情](./model-retry.md)。当前仅在绑定工作区且有效能力确认支持工具调用时发送 Read 定义；执行由持久内核派发，SDK 不自动执行本地工具。未声明工具时出现调用及未开放的其他输出仍明确报错。缺少协议终态的断流在模型接入层统一判为失败。单轮上下文、业务运行状态和持久化现已接入[运行内核](../harness/harness.md)；文本 Read 的有界调用及结果续答已接入，详见[Read 工具](../workspace/read-tool.md)；其他工具按后续阶段接入。

新版 Anthropic 适配器的 `anthropic.message_start` 是已知传输元数据通知，驱动略过此通知，正文和终态仍走统一事件。其余未知自定义输出继续明确失败，不隐式执行工具或开放新能力。

## 真实接口验证入口

桌面界面通过左下角头像或设置按钮进入独立设置页，输入框中的“配置模型”也会打开同一页面。设置导航替换会话侧栏，模型设置首页以单列紧凑列表展示已保存的模型档案，只标出当前使用和需要处理的状态；顶部“添加模型服务商”进入双列厂商卡片，使用 Lobe Icons（模型品牌图标库）官方静态 SVG（矢量图）标识。只有一个渠道的厂商点击后直接进入编辑，多渠道厂商在下方列出套餐和接口，并标出调用待接入和已有档案数。选择套餐或渠道后创建档案，先选接口协议（有目录预设地址的协议标为“预设”）再填地址，填写共享的密钥和可选接口地址，在档案内添加多个模型、设置默认模型及各自的输出预算和温度参数，最后显式保存。其余设置分类暂为禁用占位。

档案编辑区沿用紧凑分区布局：图标与档案标题位于表单上方，服务商和档案名称并排，连接区包含密钥显隐、默认地址恢复、请求地址预览及三个协议按钮。协议按钮使用 OpenAI 和 Anthropic 的静态品牌标识，可以直接选择；切换协议保留自定义地址，选择随档案保存。三种协议都已适配；所选协议缺少预设或自定义地址时显示“需要填写接口地址”，可保存非活动档案，填写地址后才可选用。当前档案切换为缺少地址的协议时会明确停用；模型已不可用或缺少地址的档案不能从聊天选择器选用。

接口地址预设直接读取维护包的 `protocolBaseURLs`。包的 `apiBase` 保留上游提供的默认根地址；人工核验的协议端点由厂商规则单独记录，并可覆盖同一渠道多个协议的差异。当前 DeepSeek 的 Chat Completions 与 Responses 共用 `https://api.deepseek.com`，Anthropic 使用 `https://api.deepseek.com/anthropic/v1`；其余渠道只显示维护包明确记录的地址，不由界面猜测或借用同厂商其他地区、套餐的地址。

新建档案和编辑未保存地址的旧档案时，有预设的当前协议直接填入输入值。点选协议时，空地址或目录预设地址随协议更新；新协议没有预设时清空旧预设并显示填写提示，手动填写的自定义地址保留。恢复按钮填回当前协议的目录地址，无预设时禁用；档案卡片也按已保存协议展示地址，不跨协议回退。DeepSeek 的三个地址分别来自[官方接入说明](https://api-docs.deepseek.com/guides/codex)和[Responses API 文档](https://api-docs.deepseek.com/guides/responses_api)。地址预填和本地配置校验不发请求，不等于已经验证供应商。

模型清单使用紧凑单选行设置默认模型，铅笔按钮打开该模型的独立编辑弹窗。可设置上下文窗口、输出预算、温度、输入类型、模型能力和推理映射。弹窗“完成”只更新档案草稿，取消或关闭丢弃本次编辑；“保存设置”才会落盘。“添加模型”打开独立 shadcn Dialog，支持搜索模型名称或调用标识，清单使用 Switch 开关选择多个模型。选择暂存在弹窗中，搜索不会丢失选择；完成后应用到档案草稿，取消、关闭或 Escape 丢弃本次选择并返回添加按钮焦点。弹窗列表在内部滚动，搜索和操作区保持可见。重新开启已有模型保留其参数与能力覆盖，默认模型仍在清单时不变；移除默认模型时选用剩余清单首项。最后一个模型不能直接移除，选择为空时不能完成，保存时仍校验非空清单与默认模型归属。设置正文保留原生滚动，滚动条位于工作区内部且轨道透明。

能力元数据从调用记录读取文字、图片、视频、音频、PDF 输入类型，以及原生联网搜索、JSON Schema（JSON 结构模式）输出与推理档位。输入类型和模型能力使用带 Lucide 图标的 shadcn Switch（开关），只提供开启与关闭；目录明确支持的项目默认开启，未收录或未支持的项目默认关闭。自定义推理与允许关闭推理也使用同一个开关组件，支持标签点击和键盘操作。目录底层仍区分支持/不支持/未知，未收录不等于明确不支持。每个模型只保存手工修改项，未修改项继续跟随当前目录；同一模型在不同档案的覆盖互相独立，可恢复继承。弹窗挂载在页面顶层，正文超过窗口高度时在弹窗内部滚动，底部操作区保持可见。上下文摘要使用十进制单位：百万以下显示整数 K，百万及以上显示整数 M，均向下取整。例如 800999 显示 800K，1050000 显示 1M；列表悬停提示和存储仍保留原始整数。输出预算独立参与请求，不能超过已知的渠道上限。

推理配置支持有序档位、默认档位、允许关闭、预设字段格式与逐档静态 JSON 参数映射。映射绑定配置时的协议，改协议不会静默改写它；本地预览只显示该档位的字段，不发网络请求。OpenAI 预设区分 Chat 的 `reasoning_effort` 和 Responses 的 `reasoning.effort`；Anthropic 预设使用 adaptive thinking（自适应推理）。开关格式不区分开启档位，需分档时用自定义映射。格式存在不表示任意模型支持该档位或关闭；具体由模型和接口决定。[OpenAI 推理说明](https://developers.openai.com/api/docs/guides/reasoning)、[Anthropic 推理说明](https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking)

输入类型和结构化输出仍标记“仅保存配置”，输入框图片附件尚未接入；已支持的视觉模型可通过 ReadImage 按路径读取图片，行为见图片路径读取设计。原生搜索开关对 Responses 与 Anthropic Messages 协议开放，不按模型名、渠道或自定义地址筛选；用户明确开启后分别使用现有 OpenAI 与 Anthropic SDK 的协议工具封装。Chat Completions 不发送厂商托管搜索工具。服务端能力仍由模型和服务商决定，可能拒绝、忽略或返回错误；LimeA 不自动回退到第三方来源。Kimi 的内置搜索函数不属于上述协议工具。模型参数中的“原生联网搜索”只表示用户是否尝试请求该能力，不代表目录确认支持。DeepSeek 的独立 Search / Fetch HTTP API（网页搜索与抓取接口）尚未直接接入；Responses 搜索复用协议内的 `web_search`。推理区已接到输入框的“思考”菜单与实际请求。自定义映射只允许静态 JSON 对象，不执行代码；保存时共同校验请求保留字段、档位覆盖、嵌套深度和字节上限，运行时只允许推理字段。

### 聊天推理强度

“思考”使用现有 Radix Popover（浮层组件）与浏览器原生范围滑块，只显示模型实际支持的档位，不提供额外的“自动”选项；单一档位只显示当前值，不绘制不可调节的滑杆。档位名称在界面上按语言显示（中文为 `minimal` 极简、`low` 低、`medium` 中、`high` 高、`xhigh` 超高、`max` 极致，`none` / `off` 为“关闭”，`on` 为“开启”），发送给模型的仍是原始档位字符串；自定义映射中未收录的档位直接显示原文，不随厂商更新维护固定映射表。目录提供 `reasoning.supported`、可选 `reasoning.efforts`、控制形态 `reasoning.forms` 与关闭结论 `reasoning.canDisable`。用户在 2026-10-13 确认由 LimeA 的 [reasoning-toggles.ts](../../src/integrations/models/reasoning-toggles.ts) 维护必要的开关映射，按当前渠道、模型和协议投影成 `reasoningToggles`，界面和后台共用同一结论。开关式只显示开启/关闭两项；切换模型或协议后，仍受支持的会话档位继续使用，否则回退对应默认值。目录不支持推理或当前协议没有可用控制方式时，输入框不渲染思考控件及其容器。不能关闭思考只会排除 `none` / `off`，不会隐藏目录提供的 effort 档位。

已核实映射：

| 渠道                       | Chat Completions                                              | Anthropic Messages                          | Responses                                            |
| -------------------------- | ------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------- |
| MiniMax-M3 四个直供入口    | `thinking.type=adaptive/disabled`，默认开启                   | `thinking.type=adaptive/disabled`，默认关闭 | `reasoning.effort=high/none`，默认关闭               |
| GLM、Kimi、MiMo 开关式模型 | `thinking.type=enabled/disabled`                              | `thinking.type=enabled/disabled`            | `reasoning.effort=high/none`                         |
| 百炼可关闭模型             | `enable_thinking=true/false`                                  | `thinking.type=enabled/disabled`            | `reasoning.effort=high/none`，仅目录提供该端点时开放 |
| 火山可关闭模型             | `thinking.type=enabled/disabled`；托管 MiniMax-M3 用 adaptive | 同左                                        | `reasoning.effort=high/minimal`                      |
| Gemma 4 自托管兼容入口     | `chat_template_kwargs.enable_thinking=true/false`             | 未开放                                      | 未开放                                               |

Gemma 的模板开关只在明确配置了自定义兼容地址时开放，不能套到 Google 默认地址。开关请求只追加上述推理字段，消息、凭据、输出预算及 Responses 的 `store: false` 保持由原适配器管理。预算式模型的具体预算仍由手工映射配置，此次不自动编造预算。

参数核对来源：[MiniMax Chat](https://platform.minimax.io/docs/api-reference/text-openai-api)、[MiniMax Messages](https://platform.minimax.io/docs/api-reference/text-chat-anthropic)、[MiniMax Responses](https://platform.minimax.io/docs/api-reference/responses-create)、[MiMo Responses](https://mimo.mi.com/docs/en-US/api/chat/responses)、[MiMo Messages](https://mimo.mi.com/docs/en-US/api/chat/anthropic-api)、[百炼 Chat](https://www.alibabacloud.com/help/tc/model-studio/qwen-api-via-openai-chat-completions)、[百炼 Messages](https://help.aliyun.com/en/model-studio/anthropic-api-messages)、[GLM Chat](https://docs.z.ai/api-reference/llm/chat-completion)，其余渠道结合固定目录包的维护说明。映射不等于所有渠道都完成真实接口测试。

MiniMax 官方明确 M2 系列无法关闭，M3.1-Flash-Preview 始终思考，因此应用将这些直供型号的关闭结论收紧为 no；未改写上游目录。M3.1-Flash-Preview 仍提供 `low`、`medium`、`high`、`xhigh`、`max` 档位，不能关闭只排除 `none` / `off`。不能关闭的模型不应用旧自定义覆盖；不支持推理的模型不开放选择，后台忽略切换前遗留的档位，不发送不受支持的控制参数。

`sampling.temperature` 随调用记录投影到参数弹窗。明确 unsupported（不支持）时输入禁用，已保存的温度保留供读取，模型工厂在三个协议的请求中均省略它；supported（支持）与 unknown（未知）维持原有显式设置行为，未知不会自动变成支持。

可调模型的有效自定义映射优先于内置开关和目录档位，只用于绑定的协议，关闭项必须由 `allowOff` 明确声明。新会话的输入框初始选择依次采用有效的配置默认值、受支持的 `high`、首个非关闭档位；只有关闭项时使用该唯一档位。后两项是 LimeA 的应用回退策略，不作为厂商默认值写回目录。未操作滑块时也发送界面显示的具体档位；开关式仍优先使用上表的协议默认值。Anthropic 的原始档位还需要能被已安装适配器的 effort 枚举编码，其余两个适配器保留厂商原始字符串。

已有会话按“当前模型下的临时选择、受当前模型支持的会话档位、模型默认值”的顺序显示。切换档案、模型、协议、地址或映射后，临时选择失效，会话档位仍按新模型的支持范围校验。未绑定会话的临时选择由工作区持有，欢迎输入框切换到对话输入框时保持选择，重启不恢复草稿档位；已绑定会话的选择保存到数据库，刷新和重启后可恢复。运行中允许调整，已开始的模型请求保持原参数，后续模型步骤读取最新保存值；调整不会取消或重发当前请求。程序化续跑省略强度时读取会话值，不把输入框的默认回退策略隐式套用到无会话档位的调用路径。

发送时通过 `StartChatRunInput.reasoningLevel` 传递显式选择，包括开关式的 on/off；提交值优先于会话值，随运行接纳写入会话。主进程只投影当前模型的推理映射和连接到后台，后台再次校验后创建捕获配置的驱动。格式非法的档位或损坏的映射在创建会话和运行记录之前拒绝，不发网络请求；格式合法但已不受新模型支持的档位回退配置默认值，没有默认值时省略控制参数。协议不匹配的旧映射仍保留，当前协议有内置开关时使用它，否则使用接口默认；旧映射档位不能套到新协议。

MiniMax 与 DeepSeek 的 Responses 接口通过 `response.reasoning_text.delta` 返回思考正文，区别于标准 OpenAI 的思考摘要事件。接入层复用 `@ai-sdk/provider-utils` 的事件流解析器，将正文事件适配为当前 SDK 可消费的推理事件，再进入同一条流式投影与持久化链路；保留正文、工具、用量、取消及错误语义。是否显示思考取决于服务实际返回的内容，不能仅凭界面没有思考块判断模型未思考。

目录档位复用供应商选项：Chat Completions 的 `reasoningEffort` 编码为 `reasoning_effort`；Anthropic 的 `effort` 编码为 `output_config.effort`，不自动补 adaptive 或预算；Responses 编码为 `reasoning.effort`。Responses 使用 `forceReasoning` 避免兼容模型因名称不被识别而丢失档位，同时保留 `store: false`，不额外请求推理摘要。[兼容适配器选项](https://ai-sdk.dev/providers/openai-compatible-providers#chat-model-options)、[Anthropic 推理选项](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic#reasoning)、[Responses 适配器选项](https://ai-sdk.dev/providers/ai-sdk-providers/openai)

手工映射使用预览中的原始请求字段，由 SDK 的自定义请求函数补到编码后的正文，认证、消息、流解析和取消仍由 SDK 管理。运行边界只允许 `reasoning_effort`、`reasoning`、`thinking`、`enable_thinking`、`thinking_budget`、只含 effort 的 `output_config`，以及只含布尔值 enable_thinking 的 `chat_template_kwargs`，不能接管消息、工具、输出预算、`store` 或供应商会话。旧配置格式保持可读取、可编辑，不静默改写；包含其他字段的映射需修改后再运行。自定义预算与格式需要对应模型和端点支持，不能把静态配置校验等同于真实调用验证。

在“设置 → 模型设置 → 添加模型服务商”选择 Meta，填入 [Meta Model API](https://dev.meta.ai/docs/quickstart) 密钥即可保存档案。按目录中最新正式模型的规则，默认选用 Muse Ember 1.1 和 Responses 协议。可在“添加模型”里选择 [Muse Wonder、Spark 或 Ember](https://dev.meta.ai/docs/models) 的其他版本，实际访问权限取决于 Meta 账号。

中国站 Token Plan（订阅套餐）按领取密钥的平台选择入口。使用[千问 AI](https://platform.qianwenai.com/docs/developer-guides/clients-and-developer-tools/other-tools) 时选择紫色千问图标的「千问 AI Token Plan」，使用[阿里云百炼](https://help.aliyun.com/zh/model-studio/use-chat-client-or-development-tool/) 时选择橙色阿里云图标的「阿里云百炼 → 阿里云百炼 Token Plan（中国站）」。两者分别预填 `token-plan.maas.qianwenaiapi.com` 和 `token-plan.cn-beijing.maas.aliyuncs.com`。切换聊天补全和 Anthropic 消息协议会更新预设路径，自定义地址保持原值。两个入口分别保存密钥，套餐权益以购买平台的控制台为准。

已有档案继续使用保存的地址。拆分前未填写地址的百炼中国站聊天补全档案继续连接当时的千问域名。要改用百炼地址，可在核实密钥后恢复预设并保存。

同一页的「聚合平台」分组提供 OpenRouter、硅基流动、AIHubMix、302.AI、Vercel AI Gateway、ZenMux 和 OpenCode。选择硅基流动后按密钥所属站点进入中国站或国际站。选择平台后可在「添加模型」中搜索模型名或平台模型 ID。各平台的可选模型数及协议预设见[聚合平台清单](../../packages/model-catalog/docs/模型清单.md#聚合平台)。

在「聚合平台 → OpenCode」中，按计费方式选择渠道。

- [OpenCode Zen（按量付费）](https://opencode.ai/docs/console/models/) 使用工作区余额，官方文档中称为 Console Models。
- [OpenCode Go（订阅套餐）](https://opencode.ai/docs/console/go/) 面向编程智能体，使用已开通 Go 的工作区密钥。

两个渠道都默认使用 Chat Completions。切换到 Responses 或 Anthropic Messages 时，应用按当前渠道填入[官方协议地址](https://opencode.ai/docs/console/harnesses)。两种渠道各自保存档案，LimeA 不会在请求失败时切换计费方式。已有 Go 档案仍使用原渠道和保存的地址。实际模型权限取决于工作区设置。

厂商、渠道名称及可选模型来自固定版本的模型目录，当前包含 13 个厂商和 7 个聚合平台，共 41 个渠道。同一厂商的不同渠道分别配置，也可以保存同一渠道的多套连接。`sdkPackage` 记录上游 SDK 包名，`runnableProtocols` 表示应用已安装的三个适配器，不宣称每个渠道都提供三个端点。档案存在有效模型与所选协议地址时允许选用；地址来自目录或用户明确配置，实际连通仍由模型请求验证。

可选模型按目录的 `releasedAt`（模型发布日期）从新到旧稳定排序，缺失或无效日期排到末尾，同一日期保留目录原顺序。添加模型弹窗、档案内模型清单与聊天模型选择使用统一目录顺序；展示排序不修改已有默认模型、参数或持久化清单顺序。

添加模型弹窗、档案内模型清单和输入框当前模型使用随应用打包的 Lobe Icons 静态 SVG。服务商图标表示连接渠道，模型图标表示模型品牌：优先匹配目录 canonical ID（规范模型标识）的模型部分，再读取目录家族，最后识别显示名称与调用标识中的已知家族别名。聚合渠道不会统一显示为托管平台图标，DeepSeek 蒸馏 Qwen 模型保留 DeepSeek 标识；GLM 全系列和智谱服务商统一使用 Z.ai 标识。匹配仅用于展示，无法识别时使用通用图标，不改变能力、调用参数或持久配置。

每个模型档案有独立编号、名称、渠道、调用协议、接口地址和密钥，包含多个可选模型及一个默认模型；档案内的模型共享连接，各自保存调用参数。聊天输入框先选档案，再选其清单内的模型，档案和活动模型一起原子保存；选用档案时使用其默认模型，编辑档案时保留仍在清单中的活动模型，移除活动模型时回到档案默认。删除当前档案后需重新选用，不会自动切换到其他档案。目前选择为应用级，既有运行已捕获自己的模型与凭据；会话独立绑定后续实施。

密钥由 Electron `safeStorage`（系统凭据加密能力）加密保存在用户数据目录，读取接口只返回配置摘要；页面保存成功后清空密钥输入。编辑时留空仅沿用这个档案自己的密钥，新档案必须填写密钥，不能沿用同厂商其他套餐的密钥。保存不发起模型请求，不表示已验证端点连接。

设置文件使用 version 5 的多模型档案、活动模型、可选能力覆盖与插件托管档案默认模型偏好（`pluginProfiles`）；兼容读取旧 version 1–4，读取不改写文件，首次修改时保留原编号、密钥、地址、参数并升级。插件托管档案（`apiVersion: 17`，`plugin:` 命名空间）仅放行本机回环 HTTP 网关，随插件启停自动上下线，停用后不报设置损坏，且不写入明文或加密假密钥。旧单模型档案各自升级，不自动合并不同凭据。修改与基于当前状态的校验通过队列串行执行，以临时文件重命名写入；正常退出等待已接受的保存完成。设置页和聊天区切换时保留各自的未发送草稿，每次进入设置先显示档案列表；选择同一套餐或编辑同一档案可继续未保存草稿。保存期间禁止离开设置或发起第二次修改。未保存草稿只存在于当前界面内存中；重启后读取已保存档案与模型选择。

先查看目录中的调用模型名：

```sh
pnpm smoke:models --list
```

复制 `.env.example` 为被忽略的 `.env.local`，填写 `DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL`，按需填写 `DEEPSEEK_BASE_URL`。模型名必须匹配当前目录的可用调用记录；接口地址是根路径，默认来自目录。这个文件只用于开发验证，不作为正式配置存储。

```sh
pnpm smoke:models
pnpm smoke:models --prompt "请只回复：连接成功"
```

入口由 Node.js 自带的环境文件加载能力读取配置，打印正文、结束原因和用量；`Ctrl+C` 取消，失败或超时返回非零退出码。默认输出预算为 1024，允许模型仅返回推理或因预算耗尽结束，不能仅凭命令退出成功就认定正文符合预期。该命令会访问配置的模型接口；自动测试不会读取 `.env.local` 或调用真实端点。真实端点仍需用调用方配置另行验证。

## 模型辅助与会话标题

在「设置 → 常规 → 模型辅助」开启总开关，从现有模型档案中选择一个具体模型，再开启「自动生成会话标题」。两项开关默认关闭，设置在各模式间共用。关闭总开关会保留选择和子项偏好。所选模型不可用时，设置提示重新选择。辅助调用使用这个模型，并遵守档案的输出预算。较小的上下文窗口会进一步缩短发送的正文片段。

两项都开启时，工作、聊天和学习模式里的普通新主会话先显示基于首条消息的初始标题。首条正文接纳后，后台最多尝试生成一次短标题。辅助请求只向所选服务商发送最多 1,024 字节的首条可见正文和命名指令，排除附件、历史、插件提示正文及工具使用，可能产生一次模型调用费用。无正文、模型未能提炼主题、请求失败或超过 10 秒时沿用初始标题。开启功能只影响新会话，应用重启后跳过上次未完成的请求。

标题成功保存后更新会话列表与页头。手动改名始终优先，即使用户保存了同名标题。归档会话、关闭功能、切换辅助模型或编辑所选模型档案，都会使相关在途结果失去写入资格。详情可查看[会话模式](../conversation/conversation-modes.md)。

同一分组还可单独启用[下一句建议](../conversation/next-message-suggestions.md)。它在回复完成后以浅色预览呈现可供选择的下一条消息，使用同一辅助模型档案，并读取当前会话已发送的片段和启用的相关记忆。

## 验证

```sh
pnpm typecheck:models
pnpm build:models
pnpm test:models
pnpm test:model-settings
```

类型检查与编译复用 TypeScript（带类型检查的开发语言）。接入模块独立输出到 `out/integrations/models`，使用 ESM（标准模块格式），测试加载编译后的公开入口，并在 Electron（桌面应用框架）的内置 Node.js（JavaScript 运行时）环境验证导入与模型创建。桌面测试已验证辅助进程启动、模型运行通信与开发构建路径；正式安装包中的模型路径仍需在打包阶段验证。

测试注入模拟请求函数，验证端点、渠道调用名、认证、参数、工具选择、配置错误及实例隔离；流式测试通过真实 SSE（服务端事件流）响应验证跨字节中文、正文与推理、最终用量、输出截断、HTTP 与流内错误、网络读取失败、取消、超时及提前停止读取。测试不读取真实密钥，不访问真实模型接口。`pnpm test` 包含这些测试与原有桌面启动、界面插件及退出测试。

三协议专项通过真实适配器验证同一份历史的协议编码、认证头、预算、中文分片、终态、错误脱敏、取消、超时及不完整断流。桌面测试在隔离数据目录与本地模拟端点上，通过真实聊天选择器从聊天补全切到 Anthropic 再切到 Responses，检查同会话历史、正文落库及重启读回；保存配置和重启均不会重放请求。

推理专项复用真实 SDK 检查三个协议的强度编码、底层省略强度的兼容调用、自定义默认/关闭、配置快照及映射隔离；格式非法的选择或损坏映射不会发请求或创建会话，失效档位回退新模型默认值。桌面测试通过实际思考滑块验证初始值进入请求、兼容会话档位跨模型保留、新会话默认值、轮中调整与刷新恢复、单档位展示、无“自动”入口、自定义映射与协议绑定。专项包含在 `pnpm test:harness` 和完整测试中，不读取真实密钥。

目录升级通过静态检查、桌面构建与回归。验证覆盖目录移除项不能调用但旧档案仍可读回、控制形态优先于残留档位、不能关闭时的菜单收紧、三个协议省略不支持的温度，以及真实参数弹窗的禁用提示和保留旧值。模型请求使用模拟接口验证。

内置开关映射接入后，检查、构建与相关回归通过。验证覆盖各厂商的三协议开关编码、四个 MiniMax M3 入口、不能关闭或没有思考能力时隐藏且拒绝旧关闭映射、协议切换不携带旧值，以及 Gemma 默认地址与自定义兼容入口的隔离。真实桌面验证 M3 菜单只有开启/关闭两项，隐藏后没有占位容器；请求仍使用模拟接口。

## 维护与升级

仅更新手工渠道与协议地址时，执行 `pnpm --filter @limea/model-catalog build:catalog --sync-local`，接着执行 `pnpm --filter @limea/model-catalog validate`。这会从已提交的本地快照复用上游模型和调用记录，保留上游摘要。新增上游模型或修改上游模型的能力规则时仍需完整生成目录。

新增独立渠道时，可以在登记厂商规则后执行 `pnpm --filter @limea/model-catalog run build:catalog --add-provider=<渠道标识>`。此模式保留原快照数据，在摘要后记录新增渠道及上游摘要。增量添加同一聚合平台的第二个渠道时，已有渠道只同步所属平台标识。例如新增 Zen 后，Go 的渠道标识仍是 `opencode-go`，两者都归入 `opencode`。更新已有渠道内容或修改模型定义时需全量构建后复核。

从未含聚合平台的快照一次性追加整组时，用 `pnpm --filter @limea/model-catalog run build:catalog --add-aggregators`。构建按 `canonical_model_id` 匹配已有可用语言模型，聚合渠道只新增调用记录。重复添加、缺少上游平台或某个平台没有可用的正式模型都会在写入前报错。

模型或渠道事实错误、人工实测结论和上游数据变化，在 `packages/model-catalog/data` 中修改，重新生成、校验并提交到本仓库。检查模型标识、端点、上限和有效能力，再运行上述模型测试与应用完整检查。普通安装、编译和启动使用提交在仓库内的快照，不拉取上游最新目录。

供应商请求或参数处理的变更在 LimeA 的模型接入层维护，优先升级已有供应商包；如果同时发现通用能力事实变化，再将依据补回 `packages/model-catalog`。出现兼容回归时回到上一个已验证的目录包提交及必要的消费代码，不手工编辑 `src/generated/catalog.ts` 覆盖生成结果。

## 可见推理展示

开发模式默认开启终端模型诊断。每次实际调用会输出“思考选择”（本轮提交与解析后的档位）、“实际思考参数”（最终发送字段与输出预算）、首次收到思考片段和结束统计；同轮日志使用同一运行编号。“原始思考返回”直接统计响应中的公开思考文本和思考用量，明确区分零用量与字段缺失；“思考结果”统计 SDK 适配后的输出，SDK 可能将缺失用量补零。原始统计复用已有 64 KiB 响应日志预算，超限、无法完整解析、中断时标注“部分响应”，不能据此推断整轮没有思考。参数日志只提取思考控制字段，不输出提示词、工具定义或凭据。PowerShell 可用 `$env:LIMEA_MODEL_HTTP_DEBUG = '1'` 显式启用摘要诊断，再运行 `pnpm dev`；设为 `0` 关闭，`verbose` 保持原有详细诊断模式。

单轮驱动现在把接口公开的正文与可见推理开始、增量和结束分别交给内核；只保留安全内容，不转发签名、加密思维或原始供应商元数据。三个协议共用这条路径，不根据模型名字伪造推理。实际能否得到可见推理取决于厂商、模型与请求配置；没有推理内容时不产生空的思考正文。

正文和可见推理按到达顺序形成持久分块，下一轮文本历史仍只消费兼容正文。Responses 保持 `store: false`，不会为了展示而自动索取额外摘要或回放厂商私有推理。界面只复用 AI SDK 公共消息读取器，不创建模型实例或发起模型请求。折叠、预算和快照恢复见[运行内核说明](../harness/harness.md)及[消息流依赖契约](../chat/ui-message-stream-contract.md)。

## 原生联网搜索

只有 `nativeWebSearch === true` 才尝试启用模型服务端托管搜索，缺省和 false 都使用设置中的第三方来源。开关可用于所有 Responses 与 Anthropic Messages 模型，不读取模型名称、渠道名单、目录能力或接口地址来阻止用户选择；Chat Completions 没有对应工具格式。适配器只负责按协议序列化工具，服务端是否支持仍由模型和服务商决定，失败不自动改走第三方来源。

模型原生路径和第三方 `WebSearch` 互斥，路径在本轮开始时固定。托管活动和引用来源通过公开模型事件保留并落库，不进入本地执行器。原生搜索无法由本地逐次审批器拦截。配置与插件说明见 [联网搜索与来源插件](../plugins/search-plugins.md)。
