# @limea/model-catalog

离线可用的模型元数据与能力解析层。给 Harness / Agent 客户端回答一个问题：

> 某个模型，在某个渠道上，到底有哪些能力？

包本身**不做任何网络请求、不保存密钥、不授予任何权限**。数据底座是 [models.dev](https://models.dev/api.json) 的公开快照，构建期抓取并按白名单过滤，运行时只读一份纯数据模块。

| 项       | 值                                                                                                                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 厂商     | openai、anthropic、glm、kimi、deepseek、豆包 Seed（字节跳动）、阿里云百炼、千问 AI、小米、minimax、Gemini、xAI、Meta（共 13 家） |
| 聚合平台 | OpenRouter、硅基流动、AIHubMix、302.AI、Vercel AI Gateway、ZenMux、OpenCode（共 7 家）                                           |
| 渠道     | 41 个（16 个按量付费渠道 + 14 个上游套餐渠道 + 2 个手工套餐渠道 + 9 个聚合渠道）                                                 |
| 模型     | 257 个                                                                                                                           |
| Offering | 1114 条（同一模型在不同渠道上的可调用记录，含已弃用条目）                                                                        |

字段含义、四层解析、协议地址与审计清单等实现细节见 [AGENT.md](./AGENT.md)；下方是按渠道整理的模型清单，维护源为 [`docs/模型清单.md`](./docs/模型清单.md)。

---

> 说明：只保留语言模型；已弃用条目保留并标注生命周期。
> 推理参数与关闭思考按官方资料结果填写，不再要求 API 实测。
> 多模态能力 = 输入类型（文字 / 图片 / PDF 文档 / 音频 / 视频）；原生能力 = 结构化输出（JSON Schema）/ 原生联网搜索。

## OpenAI（openai）

### OpenAI（openai，24 个）

| 模型编号                 | 名称                     | 生命周期 | 推理 | 推理参数                                 | 关闭思考 | 多模态能力          | 原生能力                 | 更新时间   |
| ------------------------ | ------------------------ | -------- | ---- | ---------------------------------------- | -------- | ------------------- | ------------------------ | ---------- |
| gpt-5.2                  | GPT-5.2                  | active   | 是   | none / low / medium / high / xhigh       | —        | 文字、图片          | 结构化输出、原生联网搜索 | 2025-12-11 |
| gpt-5.2-pro              | GPT-5.2 Pro              | active   | 是   | medium / high / xhigh                    | —        | 文字、图片          | 原生联网搜索             | 2025-12-11 |
| gpt-5.4                  | GPT-5.4                  | active   | 是   | none / low / medium / high / xhigh       | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-03-05 |
| gpt-5.4-mini             | GPT-5.4 mini             | active   | 是   | none / low / medium / high / xhigh       | —        | 文字、图片          | 结构化输出、原生联网搜索 | 2026-03-17 |
| gpt-5.4-pro              | GPT-5.4 Pro              | active   | 是   | medium / high / xhigh                    | —        | 文字、图片          | 原生联网搜索             | 2026-03-05 |
| gpt-5.5                  | GPT-5.5                  | active   | 是   | none / low / medium / high / xhigh       | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-04-23 |
| gpt-5.5-pro              | GPT-5.5 Pro              | active   | 是   | medium / high / xhigh                    | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-04-23 |
| gpt-5.6                  | GPT-5.6 Sol              | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-07-09 |
| gpt-5.6-luna             | GPT-5.6 Luna             | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-07-09 |
| gpt-5.6-sol              | GPT-5.6 Sol              | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-07-09 |
| gpt-5.6-terra            | GPT-5.6 Terra            | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-07-09 |
| gpt-6-astra              | GPT-6 Astra              | active   | 是   | low / medium / high / xhigh / max        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-09-04 |
| gpt-6-astra-healthcare   | GPT-6 Astra Healthcare   | active   | 是   | low / medium / high / xhigh / max        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-11-24 |
| gpt-6-luna               | GPT-6 Luna               | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-09-22 |
| gpt-6-sol                | GPT-6 Sol                | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-09-22 |
| gpt-6.1-sol              | GPT-6.1 Sol              | active   | 是   | low / medium / high / xhigh / max        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-09-29 |
| gpt-6.1-sol-healthcare   | GPT-6.1 Sol Healthcare   | active   | 是   | low / medium / high / xhigh / max        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-11-24 |
| gpt-6.1-terra            | GPT-6.1 Terra            | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-10-26 |
| gpt-6.2-astra            | GPT-6.2 Astra            | active   | 是   | low / medium / high / xhigh / max        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-11-17 |
| gpt-6.2-astra-healthcare | GPT-6.2 Astra Healthcare | active   | 是   | low / medium / high / xhigh / max        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-11-24 |
| gpt-6.2-sol              | GPT-6.2 Sol              | active   | 是   | low / medium / high / xhigh / max        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-11-17 |
| gpt-6.2-sol-healthcare   | GPT-6.2 Sol Healthcare   | active   | 是   | low / medium / high / xhigh / max        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-11-24 |
| gpt-daybreak-blue-latest | GPT-5.6 Sol              | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-07-09 |
| gpt-daybreak-red-latest  | Daybreak Red             | active   | 是   | none / low / medium / high / xhigh / max | —        | 文字、图片          | 结构化输出、原生联网搜索 | 2026-08-07 |

## Anthropic（anthropic）

### Anthropic（anthropic，14 个）

| 模型编号                  | 名称                      | 生命周期 | 推理 | 推理参数                                         | 关闭思考                  | 多模态能力          | 原生能力                 | 更新时间   |
| ------------------------- | ------------------------- | -------- | ---- | ------------------------------------------------ | ------------------------- | ------------------- | ------------------------ | ---------- |
| claude-fable-5            | Claude Fable 5            | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-06-09 |
| claude-fable-5-1          | Claude Fable 5.1          | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-09-01 |
| claude-fable-5-2          | Claude Fable 5.2          | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-11-09 |
| claude-haiku-4-5          | Claude Haiku 4.5 (latest) | active   | 是   | 预算：thinking.type=enabled + budget_tokens≥1024 | 可以（预算设为 0 或省略） | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2025-10-15 |
| claude-haiku-4-5-20251001 | Claude Haiku 4.5          | active   | 是   | 预算：thinking.type=enabled + budget_tokens≥1024 | 可以（预算设为 0 或省略） | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2025-10-15 |
| claude-haiku-5-5          | Claude Haiku 5.5          | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-10-07 |
| claude-opus-4-6           | Claude Opus 4.6           | active   | 是   | low / medium / high / max                        | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-03-13 |
| claude-opus-4-7           | Claude Opus 4.7           | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-04-16 |
| claude-opus-4-8           | Claude Opus 4.8           | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-05-28 |
| claude-opus-5             | Claude Opus 5             | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-07-24 |
| claude-opus-5-5           | Claude Opus 5.5           | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-09-22 |
| claude-sonnet-4-6         | Claude Sonnet 4.6         | active   | 是   | low / medium / high / max                        | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-03-13 |
| claude-sonnet-5           | Claude Sonnet 5           | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-06-30 |
| claude-sonnet-5-5         | Claude Sonnet 5.5         | active   | 是   | low / medium / high / xhigh / max                | —                         | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-09-28 |

## 智谱 GLM（glm）

### Z.ai（智谱国际站）（zai，20 个）

| 模型编号             | 名称                 | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力                | 原生能力                 | 更新时间   |
| -------------------- | -------------------- | -------- | ---- | ------------------------------------ | ------------------------------ | ------------------------- | ------------------------ | ---------- |
| glm-4-32b-0414-128k  | GLM-4-32B-0414-128K  | active   | 否   | —                                    | —                              | 文字                      | 结构化输出、原生联网搜索 | 2025-04-14 |
| glm-4.5              | GLM-4.5              | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2025-07-28 |
| glm-4.5-air          | GLM-4.5-Air          | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2025-07-28 |
| glm-4.5-flash        | GLM-4.5-Flash        | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2025-07-28 |
| glm-4.5v             | GLM-4.5V             | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字、图片、视频          | 原生联网搜索             | 2025-08-11 |
| glm-4.6              | GLM-4.6              | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2025-09-30 |
| glm-4.6v             | GLM-4.6V             | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、视频          | 原生联网搜索             | 2025-12-08 |
| glm-4.6v-flash       | GLM-4.6V-Flash       | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、视频          | 原生联网搜索             | 2025-12-08 |
| glm-4.7              | GLM-4.7              | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字                      | 原生联网搜索             | 2025-12-22 |
| glm-4.7-flash        | GLM-4.7-Flash        | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字                      | 原生联网搜索             | 2026-01-19 |
| glm-4.7-flashx       | GLM-4.7-FlashX       | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字                      | 原生联网搜索             | 2026-01-19 |
| glm-5                | GLM-5                | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2026-02-12 |
| glm-5-turbo          | GLM-5-Turbo          | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 结构化输出、原生联网搜索 | 2026-03-16 |
| glm-5.1              | GLM-5.1              | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 结构化输出、原生联网搜索 | 2026-04-07 |
| glm-5.2              | GLM-5.2              | active   | 是   | high / max                           | 可以（传 none/minimal 即关）   | 文字                      | 结构化输出、原生联网搜索 | 2026-06-13 |
| glm-5.3              | GLM-5.3              | active   | 是   | low / high / max                     | 不可关                         | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| glm-5.3-flash        | GLM-5.3-Flash        | active   | 是   | low / high / max                     | 不可关                         | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-26 |
| glm-5.3-flashx       | GLM-5.3-Flash        | active   | 是   | low / high / max                     | 不可关                         | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-26 |
| glm-5.3-flashx-legal | GLM-5.3-FlashX-Legal | active   | 是   | low / high / max                     | 不可关                         | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-02 |
| glm-5v-turbo         | GLM-5V-Turbo         | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、PDF文档、视频 | 原生联网搜索             | 2026-04-01 |

### 智谱开放平台（zhipuai，18 个）

| 模型编号             | 名称                 | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力                | 原生能力                 | 更新时间   |
| -------------------- | -------------------- | -------- | ---- | ------------------------------------ | ------------------------------ | ------------------------- | ------------------------ | ---------- |
| glm-4.5              | GLM-4.5              | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2025-07-28 |
| glm-4.5-air          | GLM-4.5-Air          | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2025-07-28 |
| glm-4.5-flash        | GLM-4.5-Flash        | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2025-07-28 |
| glm-4.5v             | GLM-4.5V             | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字、图片、视频          | 原生联网搜索             | 2025-08-11 |
| glm-4.6              | GLM-4.6              | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2025-09-30 |
| glm-4.6v             | GLM-4.6V             | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、视频          | 原生联网搜索             | 2025-12-08 |
| glm-4.6v-flash       | GLM-4.6V-Flash       | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、视频          | 原生联网搜索             | 2025-12-08 |
| glm-4.7              | GLM-4.7              | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字                      | 原生联网搜索             | 2025-12-22 |
| glm-4.7-flash        | GLM-4.7-Flash        | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字                      | 原生联网搜索             | 2026-01-19 |
| glm-4.7-flashx       | GLM-4.7-FlashX       | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字                      | 原生联网搜索             | 2026-01-19 |
| glm-5                | GLM-5                | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 原生联网搜索             | 2026-02-12 |
| glm-5.1              | GLM-5.1              | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字                      | 结构化输出、原生联网搜索 | 2026-04-07 |
| glm-5.2              | GLM-5.2              | active   | 是   | high / max                           | 可以（传 none/minimal 即关）   | 文字                      | 结构化输出、原生联网搜索 | 2026-06-13 |
| glm-5.3              | GLM-5.3              | active   | 是   | low / high / max                     | 不可关                         | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| glm-5.3-flash        | GLM-5.3-Flash        | active   | 是   | low / high / max                     | 不可关                         | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-26 |
| glm-5.3-flashx       | GLM-5.3-Flash        | active   | 是   | low / high / max                     | 不可关                         | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-26 |
| glm-5.3-flashx-legal | GLM-5.3-FlashX-Legal | active   | 是   | low / high / max                     | 不可关                         | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-02 |
| glm-5v-turbo         | GLM-5V-Turbo         | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、PDF文档、视频 | 原生联网搜索             | 2026-04-01 |

### Z.ai Coding Plan（zai-coding-plan，3 个）

| 模型编号      | 名称          | 生命周期 | 推理 | 推理参数         | 关闭思考 | 多模态能力                | 原生能力                 | 更新时间   |
| ------------- | ------------- | -------- | ---- | ---------------- | -------- | ------------------------- | ------------------------ | ---------- |
| glm-5.3       | GLM-5.3       | active   | 是   | low / high / max | 不可关   | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| glm-5.3-flash | GLM-5.3-Flash | active   | 是   | low / high / max | 不可关   | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-26 |
| glm-5.4       | GLM-5.4       | active   | 是   | low / high / max | 不可关   | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-23 |

### 智谱 Coding Plan（zhipuai-coding-plan，3 个）

| 模型编号      | 名称          | 生命周期 | 推理 | 推理参数         | 关闭思考 | 多模态能力                | 原生能力                 | 更新时间   |
| ------------- | ------------- | -------- | ---- | ---------------- | -------- | ------------------------- | ------------------------ | ---------- |
| glm-5.3       | GLM-5.3       | active   | 是   | low / high / max | 不可关   | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| glm-5.3-flash | GLM-5.3-Flash | active   | 是   | low / high / max | 不可关   | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-26 |
| glm-5.4       | GLM-5.4       | active   | 是   | low / high / max | 不可关   | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-23 |

## Kimi（kimi）

### Moonshot 国际站（moonshotai，3 个）

| 模型编号                | 名称          | 生命周期 | 推理 | 推理参数         | 关闭思考 | 多模态能力       | 原生能力                 | 更新时间   |
| ----------------------- | ------------- | -------- | ---- | ---------------- | -------- | ---------------- | ------------------------ | ---------- |
| kimi-k3                 | Kimi K3       | active   | 是   | low / high / max | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-07-16 |
| kimi-k3.1-pro           | Kimi K3.1 Pro | active   | 是   | low / high / max | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-10-23 |
| kimi-k3.1-pro-highspeed | Kimi K3.1 Pro | active   | 是   | low / high / max | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-10-23 |

### Moonshot 中国站（moonshotai-cn，3 个）

| 模型编号                | 名称          | 生命周期 | 推理 | 推理参数         | 关闭思考 | 多模态能力       | 原生能力                 | 更新时间   |
| ----------------------- | ------------- | -------- | ---- | ---------------- | -------- | ---------------- | ------------------------ | ---------- |
| kimi-k3                 | Kimi K3       | active   | 是   | low / high / max | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-07-16 |
| kimi-k3.1-pro           | Kimi K3.1 Pro | active   | 是   | low / high / max | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-10-23 |
| kimi-k3.1-pro-highspeed | Kimi K3.1 Pro | active   | 是   | low / high / max | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-10-23 |

### Kimi Code Plan（中国站）（kimi-code-plan-cn，6 个）

| 模型编号                  | 名称                      | 生命周期 | 推理 | 推理参数                | 关闭思考 | 多模态能力       | 原生能力                 | 更新时间   |
| ------------------------- | ------------------------- | -------- | ---- | ----------------------- | -------- | ---------------- | ------------------------ | ---------- |
| k3                        | Kimi K3                   | active   | 是   | none / low / high / max | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-07-16 |
| k3-256k                   | Kimi K3                   | active   | 是   | none / low / high / max | —        | 文字、图片       | 结构化输出、原生联网搜索 | 2026-07-16 |
| k3.1-pro                  | Kimi K3.1 Pro             | active   | 是   | low / high / max        | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-10-23 |
| k3.1-pro-highspeed        | Kimi K3.1 Pro             | active   | 是   | low / high / max        | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-10-23 |
| kimi-for-coding           | Kimi K2.8 Preview         | active   | 是   | none / low / high / max | —        | 文字、图片、视频 | 原生联网搜索             | 2026-09-11 |
| kimi-for-coding-highspeed | Kimi For Coding HighSpeed | active   | 是   | 档位式（档位未公布）    | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-06-12 |

### Kimi Code Plan（国际站）（kimi-code-plan-global，6 个）

| 模型编号                  | 名称                      | 生命周期 | 推理 | 推理参数                | 关闭思考 | 多模态能力       | 原生能力                 | 更新时间   |
| ------------------------- | ------------------------- | -------- | ---- | ----------------------- | -------- | ---------------- | ------------------------ | ---------- |
| k3                        | Kimi K3                   | active   | 是   | none / low / high / max | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-07-16 |
| k3-256k                   | Kimi K3                   | active   | 是   | none / low / high / max | —        | 文字、图片       | 结构化输出、原生联网搜索 | 2026-07-16 |
| k3.1-pro                  | Kimi K3.1 Pro             | active   | 是   | low / high / max        | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-10-23 |
| k3.1-pro-highspeed        | Kimi K3.1 Pro             | active   | 是   | low / high / max        | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-10-23 |
| kimi-for-coding           | Kimi K2.8 Preview         | active   | 是   | none / low / high / max | —        | 文字、图片、视频 | 原生联网搜索             | 2026-09-11 |
| kimi-for-coding-highspeed | Kimi For Coding HighSpeed | active   | 是   | 档位式（档位未公布）    | —        | 文字、图片、视频 | 结构化输出、原生联网搜索 | 2026-06-12 |

## DeepSeek（deepseek）

### DeepSeek（deepseek，2 个）

| 模型编号        | 名称                     | 生命周期 | 推理 | 推理参数         | 关闭思考 | 多模态能力 | 原生能力                 | 更新时间   |
| --------------- | ------------------------ | -------- | ---- | ---------------- | -------- | ---------- | ------------------------ | ---------- |
| deepseek-flash  | DeepSeek V4.1 Flash 1017 | active   | 是   | low / high / max | —        | 文字、图片 | 结构化输出               | 2026-10-17 |
| deepseek-v4-pro | DeepSeek V4 Pro          | active   | 是   | low / high / max | —        | 文字       | 结构化输出、原生联网搜索 | 2026-08-22 |

## 字节 豆包（火山方舟）（bytedance）

### 火山方舟（volcengine，16 个）

| 模型编号                           | 名称                     | 生命周期 | 推理 | 推理参数                   | 关闭思考                     | 多模态能力                | 原生能力                 | 更新时间   |
| ---------------------------------- | ------------------------ | -------- | ---- | -------------------------- | ---------------------------- | ------------------------- | ------------------------ | ---------- |
| deepseek-v4-1-flash-260910         | DeepSeek V4.1 Flash      | active   | 是   | none / low / high / max    | —                            | 文字、图片                | 结构化输出、原生联网搜索 | 2026-09-10 |
| deepseek-v4-1-flash-261017         | DeepSeek V4.1 Flash 1017 | active   | 是   | none / low / high / max    | —                            | 文字、图片                | 结构化输出、原生联网搜索 | 2026-10-17 |
| deepseek-v4-1-flash-economy-261017 | DeepSeek V4.1 Flash 1017 | active   | 是   | none / low / high / max    | —                            | 文字、图片                | 结构化输出、原生联网搜索 | 2026-10-17 |
| deepseek-v4-flash-ga-260731        | DeepSeek V4 Flash 0731   | active   | 是   | none / low / high / max    | —                            | 文字                      | 结构化输出、原生联网搜索 | 2026-07-31 |
| deepseek-v4-pro-ga-260813          | DeepSeek V4 Pro          | active   | 是   | none / low / high / max    | —                            | 文字                      | 结构化输出、原生联网搜索 | 2026-08-22 |
| doubao-seed-2-0-lite-260428        | Seed 2.0 Lite            | active   | 是   | none / low / medium / high | —                            | 文字、图片、音频、视频    | 结构化输出、原生联网搜索 | 2026-02-14 |
| doubao-seed-2-0-mini-260428        | Seed 2.0 Mini            | active   | 是   | none / low / medium / high | —                            | 文字、图片、音频、视频    | 结构化输出、原生联网搜索 | 2026-02-14 |
| doubao-seed-2-1-lite-260915        | Seed 2.1 Lite            | active   | 是   | none / low / medium / high | —                            | 文字、图片、音频、视频    | 结构化输出、原生联网搜索 | 2026-09-15 |
| doubao-seed-2-1-pro-260628         | Seed 2.1 Pro             | active   | 是   | none / low / medium / high | —                            | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-23 |
| doubao-seed-2-1-pro-260915         | Seed 2.1 Pro             | active   | 是   | none / low / medium / high | —                            | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-23 |
| doubao-seed-2-1-turbo-260628       | Seed 2.1 Turbo           | active   | 是   | none / low / medium / high | —                            | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-23 |
| doubao-seed-character-260628       | Seed Character           | active   | 是   | none / low / medium / high | —                            | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-23 |
| doubao-seed-evolving               | Seed Evolving            | active   | 是   | none / low / medium / high | —                            | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-23 |
| glm-5-2-260617                     | GLM-5.2                  | active   | 是   | none / high / max          | 可以（传 none/minimal 即关） | 文字                      | 结构化输出、原生联网搜索 | 2026-06-13 |
| glm-5-3-flash-260828               | GLM-5.3-Flash            | active   | 是   | low / high / max           | 不可关                       | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-26 |
| kimi-k3-1-pro-261024               | Kimi K3.1 Pro            | active   | 是   | low / high / max           | —                            | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-10-23 |

### 火山方舟 Coding Plan（volcengine-coding-plan，13 个）

| 模型编号                    | 名称                   | 生命周期 | 推理 | 推理参数                | 关闭思考 | 多模态能力                | 原生能力                 | 更新时间   |
| --------------------------- | ---------------------- | -------- | ---- | ----------------------- | -------- | ------------------------- | ------------------------ | ---------- |
| deepseek-v4-flash           | DeepSeek V4 Flash 0731 | active   | 是   | 档位式（档位未公布）    | —        | 文字                      | 结构化输出、原生联网搜索 | 2026-07-31 |
| deepseek-v4-pro             | DeepSeek V4 Pro        | active   | 是   | 档位式（档位未公布）    | —        | 文字                      | 结构化输出、原生联网搜索 | 2026-08-22 |
| deepseek-v4.1-flash         | DeepSeek V4.1 Flash    | active   | 是   | low / high / max        | —        | 文字、图片                | 结构化输出、原生联网搜索 | 2026-09-10 |
| deepseek-v4.1-flash-economy | DeepSeek V4.1 Flash    | active   | 是   | low / high / max        | —        | 文字、图片                | 结构化输出、原生联网搜索 | 2026-09-10 |
| doubao-seed-2.0-mini        | Seed 2.0 Mini          | active   | 是   | none / low / high       | —        | 文字、图片、音频、视频    | 结构化输出、原生联网搜索 | 2026-02-14 |
| doubao-seed-2.1-lite        | Seed 2.1 Lite          | active   | 是   | none / low / high       | —        | 文字、图片、音频、视频    | 结构化输出、原生联网搜索 | 2026-09-15 |
| doubao-seed-2.1-pro         | Seed 2.1 Pro           | active   | 是   | none / low / high       | —        | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-23 |
| doubao-seed-evolving        | Seed Evolving          | active   | 是   | none / low / high       | —        | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-23 |
| glm-5.3                     | GLM-5.3                | active   | 是   | low / high / max        | 不可关   | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| glm-5.3-flash               | GLM-5.3-Flash          | active   | 是   | low / high / max        | 不可关   | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-26 |
| glm-5.4                     | GLM-5.4                | active   | 是   | low / high / max        | 不可关   | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-23 |
| kimi-k2.8-preview           | Kimi K2.8 Preview      | active   | 是   | none / low / high / max | —        | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-09-11 |
| kimi-k3.1-pro               | Kimi K3.1 Pro          | active   | 是   | low / high / max        | —        | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-10-23 |

### 火山方舟 Agent Plan（volcengine-agent-plan，13 个）

| 模型编号             | 名称                | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力                | 原生能力 | 更新时间   |
| -------------------- | ------------------- | -------- | ---- | ------------------------------------ | ------------------------------ | ------------------------- | -------- | ---------- |
| deepseek-v4-flash    | DeepSeek V4 Flash   | active   | 是   | high / max                           | —                              | 文字                      | —        | 2026-04-24 |
| deepseek-v4-pro      | DeepSeek V4 Pro     | active   | 是   | high / max                           | —                              | 文字                      | —        | 2026-04-24 |
| deepseek-v4.1-flash  | DeepSeek V4.1 Flash | active   | 是   | none / low / high / max              | —                              | 文字、图片                | —        | 2026-09-10 |
| doubao-seed-2.0-mini | Seed 2.0 Mini       | active   | 是   | none / low / medium / high           | —                              | 文字、图片、音频、视频    | —        | 2026-02-14 |
| doubao-seed-2.1-lite | Seed 2.1 Lite       | active   | 是   | none / low / medium / high           | —                              | 文字、图片、音频、视频    | —        | 2026-09-15 |
| doubao-seed-2.1-pro  | Seed 2.1 Pro        | active   | 是   | none / low / medium / high           | —                              | 文字、图片、视频          | —        | 2026-06-23 |
| doubao-seed-evolving | Seed Evolving       | active   | 是   | none / low / medium / high           | —                              | 文字、图片、视频          | —        | 2026-06-23 |
| glm-5.3              | GLM-5.3             | active   | 是   | low / high / max                     | 不可关                         | 文字                      | —        | 2026-08-14 |
| glm-5.3-flash        | GLM-5.3-Flash       | active   | 是   | low / high / max                     | 不可关                         | 文字、图片、PDF文档、视频 | —        | 2026-08-26 |
| kimi-k2.7-code       | Kimi K2.7 Code      | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字、图片、视频          | —        | 2026-06-12 |
| kimi-k2.8-preview    | Kimi K2.8 Preview   | preview  | 是   | none / low / high / max              | —                              | 文字、图片、视频          | —        | 2026-09-11 |
| kimi-k3              | Kimi K3             | active   | 是   | low / high / max                     | —                              | 文字、图片、视频          | —        | 2026-07-16 |
| minimax-m3           | MiniMax-M3          | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、视频          | —        | 2026-06-25 |

## 阿里云百炼（alibaba）

### 阿里云百炼（国际站）（alibaba，30 个）

| 模型编号               | 名称                           | 生命周期 | 推理 | 推理参数                                    | 关闭思考                      | 多模态能力                | 原生能力                 | 更新时间   |
| ---------------------- | ------------------------------ | -------- | ---- | ------------------------------------------- | ----------------------------- | ------------------------- | ------------------------ | ---------- |
| deepseek-v4-flash-0731 | DeepSeek V4 Flash 0731         | active   | 是   | low / high / max                            | —                             | 文字                      | 结构化输出、原生联网搜索 | 2026-07-31 |
| glm-5.2                | GLM-5.2                        | active   | 是   | high / max                                  | 可以（传 none/minimal 即关）  | 文字                      | 结构化输出、原生联网搜索 | 2026-06-13 |
| glm-5.3-prime          | GLM-5.3                        | active   | 是   | low / high / max                            | 不可关                        | 文字                      | 原生联网搜索             | 2026-08-14 |
| kimi-k3                | Kimi K3                        | active   | 是   | low / high / max                            | —                             | 文字、图片                | 结构化输出、原生联网搜索 | 2026-07-16 |
| kimi-k3.1-pro          | Kimi K3.1 Pro                  | active   | 是   | low / medium / high / max                   | 可以：`enable_thinking=false` | 文字、图片                | 结构化输出、原生联网搜索 | 2026-10-23 |
| kimi-k3.1-pro-prime    | Kimi K3.1 Pro                  | active   | 是   | low / medium / high / max                   | 可以：`enable_thinking=false` | 文字、图片                | 结构化输出、原生联网搜索 | 2026-10-23 |
| qwen-flash             | Qwen Flash                     | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2025-07-28 |
| qwen-max               | Qwen Max                       | active   | 否   | —                                           | —                             | 文字                      | 结构化输出、原生联网搜索 | 2025-01-25 |
| qwen-mt-plus           | Qwen-MT Plus                   | active   | 否   | —                                           | —                             | 文字                      | 原生联网搜索             | 2025-01    |
| qwen-plus              | Qwen Plus                      | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2025-09-11 |
| qwen-plus-character-ja | Qwen Plus Character (Japanese) | active   | 否   | —                                           | —                             | 文字                      | 原生联网搜索             | 2024-01    |
| qwen-vl-ocr            | Qwen-VL OCR                    | active   | 否   | —                                           | —                             | 文字、图片                | 原生联网搜索             | 2025-04-13 |
| qwen3-coder-flash      | Qwen3 Coder Flash              | active   | 否   | —                                           | —                             | 文字                      | 结构化输出、原生联网搜索 | 2025-07-28 |
| qwen3-omni-flash       | Qwen3-Omni Flash               | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、音频、视频    | 原生联网搜索             | 2025-09-15 |
| qwen3-vl-plus          | Qwen3-VL Plus                  | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2025-09-23 |
| qwen3.5-122b-a10b      | Qwen3.5 122B-A10B              | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-02-23 |
| qwen3.5-27b            | Qwen3.5 27B                    | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-02-23 |
| qwen3.5-35b-a3b        | Qwen3.5 35B-A3B                | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-02-23 |
| qwen3.5-flash          | Qwen3.5 Flash                  | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-02-23 |
| qwen3.6-27b            | Qwen3.6 27B                    | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-22 |
| qwen3.6-35b-a3b        | Qwen3.6 35B-A3B                | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-17 |
| qwen3.6-flash          | Qwen3.6 Flash                  | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-27 |
| qwen3.6-plus           | Qwen3.6 Plus                   | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-02 |
| qwen3.7-flash          | Qwen3.7 Flash                  | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-07-15 |
| qwen3.7-max            | Qwen3.7 Max                    | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-05-21 |
| qwen3.7-plus           | Qwen3.7 Plus                   | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-04 |
| qwen3.8-flash          | Qwen3.8 Flash                  | active   | 是   | low / medium / xhigh                        | —                             | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-08-26 |
| qwen3.8-max            | Qwen3.8 Max                    | active   | 是   | low / medium / xhigh                        | —                             | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-03 |
| qwen3.8-omni-flash     | Qwen3.8 Omni Flash             | active   | 是   | none / low / medium / xhigh                 | —                             | 文字、图片、音频、视频    | 结构化输出、原生联网搜索 | 2026-09-17 |
| qwen4-max              | Qwen4 Max                      | active   | 是   | none / low / high / xhigh                   | 可以（传 none/minimal 即关）  | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-16 |

### 阿里云百炼（中国站）（alibaba-cn，51 个）

| 模型编号                           | 名称                               | 生命周期 | 推理 | 推理参数                                    | 关闭思考                      | 多模态能力                | 原生能力                 | 更新时间   |
| ---------------------------------- | ---------------------------------- | -------- | ---- | ------------------------------------------- | ----------------------------- | ------------------------- | ------------------------ | ---------- |
| MiniMax-M2.5                       | MiniMax-M2.5                       | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字                      | 原生联网搜索             | 2026-02-12 |
| MiniMax/MiniMax-M2.7               | MiniMax-M2.7                       | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字                      | 原生联网搜索             | 2026-03-18 |
| deepseek-r1-distill-llama-70b      | DeepSeek R1 Distill Llama 70B      | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字                      | 原生联网搜索             | 2025-01-01 |
| deepseek-r1-distill-qwen-1-5b      | DeepSeek R1 Distill Qwen 1.5B      | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字                      | 原生联网搜索             | 2025-01-01 |
| deepseek-v3.2                      | DeepSeek V3.2                      | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2025-12-01 |
| deepseek-v4-flash-0731             | DeepSeek V4 Flash 0731             | active   | 是   | low / high / max                            | —                             | 文字                      | 原生联网搜索             | 2026-07-31 |
| deepseek-v4-pro                    | DeepSeek V4 Pro                    | active   | 是   | high / max                                  | —                             | 文字                      | 结构化输出、原生联网搜索 | 2026-04-24 |
| deepseek-v4.1-flash                | DeepSeek V4.1 Flash                | active   | 是   | low / high / max                            | —                             | 文字、图片                | 结构化输出、原生联网搜索 | 2026-09-10 |
| glm-5                              | GLM-5                              | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 原生联网搜索             | 2026-02-11 |
| glm-5.1                            | GLM-5.1                            | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-04-14 |
| glm-5.2                            | GLM-5.2                            | active   | 是   | high / max                                  | 可以（传 none/minimal 即关）  | 文字                      | 结构化输出、原生联网搜索 | 2026-06-13 |
| glm-5.3                            | GLM-5.3                            | active   | 是   | low / high / max                            | 不可关                        | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| glm-5.3-prime                      | GLM-5.3                            | active   | 是   | low / high / max                            | 不可关                        | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| kimi-k2.5                          | Moonshot Kimi K2.5                 | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片、视频          | 原生联网搜索             | 2026-01-27 |
| kimi-k2.6                          | Moonshot Kimi K2.6                 | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片、视频          | 原生联网搜索             | 2026-04-21 |
| kimi-k3                            | Kimi K3                            | active   | 是   | low / high / max                            | —                             | 文字、图片                | 结构化输出、原生联网搜索 | 2026-07-16 |
| kimi-k3.1-pro                      | Kimi K3.1 Pro                      | active   | 是   | low / medium / high / max                   | 可以：`enable_thinking=false` | 文字、图片                | 结构化输出、原生联网搜索 | 2026-10-23 |
| kimi-k3.1-pro-prime                | Kimi K3.1 Pro                      | active   | 是   | low / medium / high / max                   | 可以：`enable_thinking=false` | 文字、图片                | 结构化输出、原生联网搜索 | 2026-10-23 |
| kimi/kimi-k2.5                     | kimi/kimi-k2.5                     | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-01-27 |
| qwen-deep-research                 | Qwen Deep Research                 | active   | 否   | —                                           | —                             | 文字                      | 原生联网搜索             | 2024-01    |
| qwen-doc-turbo                     | Qwen Doc Turbo                     | active   | 否   | —                                           | —                             | 文字                      | 原生联网搜索             | 2024-01    |
| qwen-flash                         | Qwen Flash                         | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2025-07-28 |
| qwen-long                          | Qwen Long                          | active   | 否   | —                                           | —                             | 文字                      | 结构化输出、原生联网搜索 | 2025-01-25 |
| qwen-max                           | Qwen Max                           | active   | 否   | —                                           | —                             | 文字                      | 结构化输出、原生联网搜索 | 2025-01-25 |
| qwen-mt-plus                       | Qwen-MT Plus                       | active   | 否   | —                                           | —                             | 文字                      | 原生联网搜索             | 2025-01    |
| qwen-plus                          | Qwen Plus                          | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2025-09-11 |
| qwen-plus-character                | Qwen Plus Character                | active   | 否   | —                                           | —                             | 文字                      | 原生联网搜索             | 2024-01    |
| qwen-vl-ocr                        | Qwen-VL OCR                        | active   | 否   | —                                           | —                             | 文字、图片                | 原生联网搜索             | 2026-09-11 |
| qwen3-coder-flash                  | Qwen3 Coder Flash                  | active   | 否   | —                                           | —                             | 文字                      | 结构化输出、原生联网搜索 | 2025-07-28 |
| qwen3-omni-flash                   | Qwen3-Omni Flash                   | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、音频、视频    | 原生联网搜索             | 2025-09-15 |
| qwen3-vl-plus                      | Qwen3-VL Plus                      | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2025-09-23 |
| qwen3.5-122b-a10b                  | Qwen3.5 122B-A10B                  | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-02-23 |
| qwen3.5-27b                        | Qwen3.5 27B                        | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-02-23 |
| qwen3.5-35b-a3b                    | Qwen3.5 35B-A3B                    | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-02-23 |
| qwen3.5-flash                      | Qwen3.5 Flash                      | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-09-22 |
| qwen3.6-27b                        | Qwen3.6 27B                        | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-22 |
| qwen3.6-35b-a3b                    | Qwen3.6 35B-A3B                    | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-17 |
| qwen3.6-flash                      | Qwen3.6 Flash                      | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-27 |
| qwen3.6-plus                       | Qwen3.6 Plus                       | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-02 |
| qwen3.7-flash                      | Qwen3.7 Flash                      | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-07-15 |
| qwen3.7-max                        | Qwen3.7 Max                        | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-05-21 |
| qwen3.7-plus                       | Qwen3.7 Plus                       | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-04 |
| qwen3.8-flash                      | Qwen3.8 Flash                      | active   | 是   | low / medium / xhigh                        | —                             | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-08-26 |
| qwen3.8-max                        | Qwen3.8 Max                        | active   | 是   | low / medium / xhigh                        | —                             | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-03 |
| qwen3.8-omni-flash                 | Qwen3.8 Omni Flash                 | active   | 是   | none / low / medium / xhigh                 | —                             | 文字、图片、音频、视频    | 结构化输出、原生联网搜索 | 2026-09-17 |
| qwen4-max                          | Qwen4 Max                          | active   | 是   | none / low / high / xhigh                   | 可以（传 none/minimal 即关）  | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-16 |
| siliconflow/deepseek-r1-0528       | siliconflow/deepseek-r1-0528       | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字                      | 结构化输出、原生联网搜索 | 2025-11-25 |
| siliconflow/deepseek-v3-0324       | siliconflow/deepseek-v3-0324       | active   | 否   | —                                           | —                             | 文字                      | 结构化输出、原生联网搜索 | 2025-11-25 |
| siliconflow/deepseek-v3.1-terminus | siliconflow/deepseek-v3.1-terminus | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2025-11-25 |
| siliconflow/deepseek-v3.2          | siliconflow/deepseek-v3.2          | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2025-12-03 |
| tongyi-intent-detect-v3            | Tongyi Intent Detect V3            | active   | 否   | —                                           | —                             | 文字                      | 原生联网搜索             | 2024-01    |

### 阿里云百炼 Token Plan（国际站）（alibaba-token-plan，20 个）

| 模型编号                 | 名称                     | 生命周期 | 推理 | 推理参数                                    | 关闭思考                      | 多模态能力                | 原生能力                 | 更新时间   |
| ------------------------ | ------------------------ | -------- | ---- | ------------------------------------------- | ----------------------------- | ------------------------- | ------------------------ | ---------- |
| MiniMax-M2.5             | MiniMax-M2.5             | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字                      | 原生联网搜索             | 2026-02-12 |
| deepseek-v4-flash-0731   | DeepSeek V4 Flash 0731   | active   | 是   | high / max                                  | —                             | 文字                      | 结构化输出、原生联网搜索 | 2026-07-31 |
| deepseek-v4-pro          | DeepSeek V4 Pro          | active   | 是   | high / max                                  | —                             | 文字                      | 结构化输出、原生联网搜索 | 2026-04-24 |
| deepseek-v4-pro-0813     | DeepSeek V4 Pro          | active   | 是   | high / max                                  | —                             | 文字                      | 结构化输出、原生联网搜索 | 2026-08-22 |
| deepseek-v4.1-flash      | DeepSeek V4.1 Flash      | active   | 是   | low / high / max                            | —                             | 文字、图片                | 原生联网搜索             | 2026-09-10 |
| deepseek-v4.1-flash-1017 | DeepSeek V4.1 Flash 1017 | active   | 是   | low / high / max                            | —                             | 文字、图片                | 原生联网搜索             | 2026-10-17 |
| glm-5                    | GLM-5                    | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-02-12 |
| glm-5.1                  | GLM-5.1                  | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-04-07 |
| glm-5.2                  | GLM-5.2                  | active   | 是   | high / max                                  | 可以（传 none/minimal 即关）  | 文字                      | 结构化输出、原生联网搜索 | 2026-06-13 |
| glm-5.3                  | GLM-5.3                  | active   | 是   | low / high / max                            | 不可关                        | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| kimi-k2.5                | Kimi K2.5                | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-01-27 |
| kimi-k2.6                | Kimi K2.6                | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-20 |
| kimi-k2.7-code           | Kimi K2.7 Code           | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-12 |
| qwen3.6-flash            | Qwen3.6 Flash            | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-27 |
| qwen3.6-plus             | Qwen3.6 Plus             | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-02 |
| qwen3.7-max              | Qwen3.7 Max              | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-05-21 |
| qwen3.7-plus             | Qwen3.7 Plus             | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-04 |
| qwen3.8-flash            | Qwen3.8 Flash            | active   | 是   | low / medium / xhigh                        | —                             | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-08-26 |
| qwen3.8-max              | Qwen3.8 Max              | active   | 是   | low / medium / xhigh                        | —                             | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-03 |
| qwen4-max                | Qwen4 Max                | active   | 是   | none / low / high / xhigh                   | 可以（传 none/minimal 即关）  | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-16 |

### 阿里云百炼 Token Plan（中国站）（alibaba-token-plan-cn，20 个）

| 模型编号                 | 名称                     | 生命周期 | 推理 | 推理参数                                    | 关闭思考                      | 多模态能力                | 原生能力                 | 更新时间   |
| ------------------------ | ------------------------ | -------- | ---- | ------------------------------------------- | ----------------------------- | ------------------------- | ------------------------ | ---------- |
| MiniMax-M2.5             | MiniMax-M2.5             | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字                      | 原生联网搜索             | 2026-02-12 |
| deepseek-v4-flash-0731   | DeepSeek V4 Flash 0731   | active   | 是   | high / max                                  | —                             | 文字                      | 结构化输出、原生联网搜索 | 2026-07-31 |
| deepseek-v4-pro          | DeepSeek V4 Pro          | active   | 是   | high / max                                  | —                             | 文字                      | 结构化输出、原生联网搜索 | 2026-04-24 |
| deepseek-v4-pro-0813     | DeepSeek V4 Pro          | active   | 是   | high / max                                  | —                             | 文字                      | 结构化输出、原生联网搜索 | 2026-08-22 |
| deepseek-v4.1-flash      | DeepSeek V4.1 Flash      | active   | 是   | low / high / max                            | —                             | 文字、图片                | 结构化输出、原生联网搜索 | 2026-09-10 |
| deepseek-v4.1-flash-1017 | DeepSeek V4.1 Flash 1017 | active   | 是   | low / high / max                            | —                             | 文字、图片                | 结构化输出、原生联网搜索 | 2026-10-17 |
| glm-5                    | GLM-5                    | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-02-12 |
| glm-5.1                  | GLM-5.1                  | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-04-07 |
| glm-5.2                  | GLM-5.2                  | active   | 是   | high / max                                  | 可以（传 none/minimal 即关）  | 文字                      | 结构化输出、原生联网搜索 | 2026-06-13 |
| glm-5.3                  | GLM-5.3                  | active   | 是   | low / high / max                            | 不可关                        | 文字                      | 结构化输出、原生联网搜索 | 2026-08-14 |
| kimi-k2.5                | Kimi K2.5                | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-01-27 |
| kimi-k2.6                | Kimi K2.6                | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-20 |
| kimi-k2.7-code           | Kimi K2.7 Code           | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-12 |
| qwen3.6-flash            | Qwen3.6 Flash            | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-27 |
| qwen3.6-plus             | Qwen3.6 Plus             | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-04-02 |
| qwen3.7-max              | Qwen3.7 Max              | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字                      | 结构化输出、原生联网搜索 | 2026-05-21 |
| qwen3.7-plus             | Qwen3.7 Plus             | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-06-04 |
| qwen3.8-flash            | Qwen3.8 Flash            | active   | 是   | low / medium / xhigh                        | —                             | 文字、图片、视频          | 结构化输出、原生联网搜索 | 2026-08-26 |
| qwen3.8-max              | Qwen3.8 Max              | active   | 是   | low / medium / xhigh                        | —                             | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-08-03 |
| qwen4-max                | Qwen4 Max                | active   | 是   | none / low / high / xhigh                   | 可以（传 none/minimal 即关）  | 文字、图片、PDF文档、视频 | 结构化输出、原生联网搜索 | 2026-11-16 |

### 阿里云百炼 Coding Plan（国际站）（alibaba-coding-plan，5 个）

| 模型编号     | 名称         | 生命周期 | 推理 | 推理参数                                    | 关闭思考                      | 多模态能力       | 原生能力     | 更新时间   |
| ------------ | ------------ | -------- | ---- | ------------------------------------------- | ----------------------------- | ---------------- | ------------ | ---------- |
| MiniMax-M2.5 | MiniMax-M2.5 | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字             | 原生联网搜索 | 2026-02-12 |
| glm-5        | GLM-5        | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字             | 原生联网搜索 | 2026-02-11 |
| kimi-k2.5    | Kimi K2.5    | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片、视频 | 原生联网搜索 | 2026-01-27 |
| qwen3.6-plus | Qwen3.6 Plus | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频 | 原生联网搜索 | 2026-04-02 |
| qwen3.7-plus | Qwen3.7 Plus | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频 | 原生联网搜索 | 2026-06-04 |

### 阿里云百炼 Coding Plan（中国站）（alibaba-coding-plan-cn，5 个）

| 模型编号     | 名称         | 生命周期 | 推理 | 推理参数                                    | 关闭思考                      | 多模态能力       | 原生能力     | 更新时间   |
| ------------ | ------------ | -------- | ---- | ------------------------------------------- | ----------------------------- | ---------------- | ------------ | ---------- |
| MiniMax-M2.5 | MiniMax-M2.5 | active   | 是   | 强制思考（无档位）                          | 不可关                        | 文字             | 原生联网搜索 | 2026-02-12 |
| glm-5        | GLM-5        | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字             | 原生联网搜索 | 2026-02-11 |
| kimi-k2.5    | Kimi K2.5    | active   | 是   | 开关：enable_thinking                       | 可以：`enable_thinking=false` | 文字、图片       | 原生联网搜索 | 2026-01-27 |
| qwen3.6-plus | Qwen3.6 Plus | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频 | 原生联网搜索 | 2026-04-02 |
| qwen3.7-plus | Qwen3.7 Plus | active   | 是   | 开关+预算：enable_thinking；thinking_budget | 可以：`enable_thinking=false` | 文字、图片、视频 | 原生联网搜索 | 2026-06-04 |

## 千问 AI（qwen）

### 千问 AI Token Plan（qwen-token-plan-cn，16 个）

[千问个人版支持的模型](https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview)中有固定模型定义的语言模型，使用[千问平台的协议地址](https://platform.qianwenai.com/docs/developer-guides/clients-and-developer-tools/other-tools)。

| 模型编号                 | 名称                     | 生命周期 | 推理 | 推理参数                  | 关闭思考 | 多模态能力                 | 原生能力 | 更新时间   |
| ------------------------ | ------------------------ | -------- | ---- | ------------------------- | -------- | -------------------------- | -------- | ---------- |
| deepseek-v4-flash-0731   | DeepSeek V4 Flash 0731   | active   | 是   | none / low / high / max   | —        | 文字                       | —        | 2026-07-31 |
| deepseek-v4-pro          | DeepSeek V4 Pro          | active   | 是   | high / max                | —        | 文字                       | —        | 2026-04-24 |
| deepseek-v4-pro-0813     | DeepSeek V4 Pro          | active   | 是   | low / high / max          | —        | 文字                       | —        | 2026-08-22 |
| deepseek-v4.1-flash      | DeepSeek V4.1 Flash      | active   | 是   | none / low / high / max   | —        | 文字、图片、PDF 文档、视频 | —        | 2026-09-10 |
| deepseek-v4.1-flash-1017 | DeepSeek V4.1 Flash 1017 | active   | 是   | none / low / high / max   | —        | 文字、图片、PDF 文档、视频 | —        | 2026-10-17 |
| deepseek-v4.1-flash-1214 | DeepSeek V4.1 Flash 1214 | active   | 是   | low / high / max          | —        | 文字、图片                 | —        | 2026-12-14 |
| glm-5.2                  | GLM-5.2                  | active   | 是   | high / max                | 可关     | 文字                       | —        | 2026-06-16 |
| glm-5.3                  | GLM-5.3                  | active   | 是   | low / high / max          | 不可关   | 文字                       | —        | 2026-08-14 |
| glm-5.4                  | GLM-5.4                  | active   | 是   | low / high / max          | 不可关   | 文字、图片、PDF 文档、视频 | —        | 2026-11-23 |
| qwen3.6-flash            | Qwen3.6 Flash            | active   | 是   | 开关 + 预算               | 可关     | 文字、图片、视频           | —        | 2026-04-27 |
| qwen3.7-max              | Qwen3.7 Max              | active   | 是   | 开关 + 预算               | 可关     | 文字                       | —        | 2026-05-21 |
| qwen3.7-plus             | Qwen3.7 Plus             | active   | 是   | 开关 + 预算               | 可关     | 文字、图片、视频           | —        | 2026-06-04 |
| qwen3.8-flash            | Qwen3.8 Flash            | active   | 是   | low / medium / xhigh      | —        | 文字、图片、视频           | —        | 2026-08-26 |
| qwen3.8-max              | Qwen3.8 Max              | active   | 是   | low / medium / xhigh      | —        | 文字、图片、PDF 文档、视频 | —        | 2026-08-03 |
| qwen4-35b-a3b            | Qwen4 35B-A3B            | active   | 是   | none / low / high / xhigh | 可关     | 文字、图片、视频           | —        | 2026-12-04 |
| qwen4-max                | Qwen4 Max                | active   | 是   | none / low / high / xhigh | 可关     | 文字、图片、PDF 文档、视频 | —        | 2026-11-16 |

## 小米 MiMo（xiaomi）

### 小米 MiMo（xiaomi，3 个）

| 模型编号                 | 名称                     | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力             | 原生能力                 | 更新时间   |
| ------------------------ | ------------------------ | -------- | ---- | ------------------------------------ | ------------------------------ | ---------------------- | ------------------------ | ---------- |
| mimo-v2.6-flash          | MiMo-V2.6-Flash          | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |
| mimo-v2.6-pro            | MiMo-V2.6-Pro            | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |
| mimo-v2.6-pro-ultraspeed | MiMo-V2.6-Pro-UltraSpeed | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |

### 小米 MiMo Token Plan（中国集群）（xiaomi-token-plan-cn，2 个）

| 模型编号        | 名称            | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力             | 原生能力                 | 更新时间   |
| --------------- | --------------- | -------- | ---- | ------------------------------------ | ------------------------------ | ---------------------- | ------------------------ | ---------- |
| mimo-v2.6-flash | MiMo-V2.6-Flash | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |
| mimo-v2.6-pro   | MiMo-V2.6-Pro   | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |

### 小米 MiMo Token Plan（新加坡集群）（xiaomi-token-plan-sgp，2 个）

| 模型编号        | 名称            | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力             | 原生能力                 | 更新时间   |
| --------------- | --------------- | -------- | ---- | ------------------------------------ | ------------------------------ | ---------------------- | ------------------------ | ---------- |
| mimo-v2.6-flash | MiMo-V2.6-Flash | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |
| mimo-v2.6-pro   | MiMo-V2.6-Pro   | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |

### 小米 MiMo Token Plan（欧洲集群）（xiaomi-token-plan-ams，2 个）

| 模型编号        | 名称            | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力             | 原生能力                 | 更新时间   |
| --------------- | --------------- | -------- | ---- | ------------------------------------ | ------------------------------ | ---------------------- | ------------------------ | ---------- |
| mimo-v2.6-flash | MiMo-V2.6-Flash | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |
| mimo-v2.6-pro   | MiMo-V2.6-Pro   | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-22 |

## MiniMax（minimax）

### MiniMax 国际站（minimax，3 个）

| 模型编号           | 名称               | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力       | 原生能力     | 更新时间   |
| ------------------ | ------------------ | -------- | ---- | ------------------------------------ | ------------------------------ | ---------------- | ------------ | ---------- |
| MiniMax-M3         | MiniMax-M3         | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、视频 | 原生联网搜索 | 2026-06-25 |
| MiniMax-M3.1-Flash | MiniMax-M3.1-Flash | active   | 是   | low / medium / high / xhigh / max    | —                              | 文字、图片、视频 | 原生联网搜索 | 2026-10-19 |
| MiniMax-M4         | MiniMax-M4         | active   | 是   | low / medium / high / xhigh / max    | 不可关                         | 文字、图片、视频 | 原生联网搜索 | 2026-12-03 |

### MiniMax 中国站（minimax-cn，3 个）

| 模型编号           | 名称               | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力       | 原生能力     | 更新时间   |
| ------------------ | ------------------ | -------- | ---- | ------------------------------------ | ------------------------------ | ---------------- | ------------ | ---------- |
| MiniMax-M3         | MiniMax-M3         | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片、视频 | 原生联网搜索 | 2026-06-25 |
| MiniMax-M3.1-Flash | MiniMax-M3.1-Flash | active   | 是   | low / medium / high / xhigh / max    | —                              | 文字、图片、视频 | 原生联网搜索 | 2026-10-19 |
| MiniMax-M4         | MiniMax-M4         | active   | 是   | low / medium / high / xhigh / max    | 不可关                         | 文字、图片、视频 | 原生联网搜索 | 2026-12-03 |

### MiniMax M Plan（国际站）（minimax-coding-plan，2 个）

| 模型编号           | 名称               | 生命周期 | 推理 | 推理参数                          | 关闭思考 | 多模态能力       | 原生能力     | 更新时间   |
| ------------------ | ------------------ | -------- | ---- | --------------------------------- | -------- | ---------------- | ------------ | ---------- |
| MiniMax-M3.1-Flash | MiniMax-M3.1-Flash | active   | 是   | low / medium / high / xhigh / max | —        | 文字、图片、视频 | 原生联网搜索 | 2026-10-19 |
| MiniMax-M4         | MiniMax-M4         | active   | 是   | low / medium / high / xhigh / max | 不可关   | 文字、图片、视频 | 原生联网搜索 | 2026-12-03 |

### MiniMax M Plan（中国站）（minimax-cn-coding-plan，2 个）

| 模型编号           | 名称               | 生命周期 | 推理 | 推理参数                          | 关闭思考 | 多模态能力       | 原生能力     | 更新时间   |
| ------------------ | ------------------ | -------- | ---- | --------------------------------- | -------- | ---------------- | ------------ | ---------- |
| MiniMax-M3.1-Flash | MiniMax-M3.1-Flash | active   | 是   | low / medium / high / xhigh / max | —        | 文字、图片、视频 | 原生联网搜索 | 2026-10-19 |
| MiniMax-M4         | MiniMax-M4         | active   | 是   | low / medium / high / xhigh / max | 不可关   | 文字、图片、视频 | 原生联网搜索 | 2026-12-03 |

## Google Gemini（google）

### Google Gemini（google，20 个）

| 模型编号                           | 名称                                    | 生命周期 | 推理 | 推理参数                             | 关闭思考                       | 多模态能力                      | 原生能力                 | 更新时间   |
| ---------------------------------- | --------------------------------------- | -------- | ---- | ------------------------------------ | ------------------------------ | ------------------------------- | ------------------------ | ---------- |
| deep-research-max-preview-04-2026  | Deep Research Max Preview (Apr-21-2026) | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字、图片、PDF文档、音频、视频 | 原生联网搜索             | 2026-04-21 |
| deep-research-preview-04-2026      | Deep Research Preview (Apr-21-2026)     | active   | 是   | 强制思考（无档位）                   | 不可关                         | 文字、图片、PDF文档、音频、视频 | 原生联网搜索             | 2026-04-21 |
| gemini-2.5-flash-lite              | Gemini 2.5 Flash-Lite                   | active   | 是   | 预算：thinkingBudget                 | 可以（预算设为 0 或省略）      | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2025-07-22 |
| gemini-3-flash-preview             | Gemini 3 Flash Preview                  | active   | 是   | minimal / low / medium / high        | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2025-12-17 |
| gemini-3.1-flash-lite-image        | Nano Banana 2 Lite                      | active   | 是   | minimal / high                       | —                              | 文字、图片、PDF文档、视频       | 原生联网搜索             | 2026-06-30 |
| gemini-3.1-flash-live-preview      | Gemini 3.1 Flash Live Preview           | active   | 是   | minimal / low / medium / high        | —                              | 文字、图片、音频、视频          | 原生联网搜索             | 2026-03-26 |
| gemini-3.1-pro-preview             | Gemini 3.1 Pro Preview                  | active   | 是   | low / medium / high                  | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-02-19 |
| gemini-3.1-pro-preview-customtools | Gemini 3.1 Pro Preview Custom Tools     | active   | 是   | low / medium / high                  | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-02-19 |
| gemini-3.5-flash-lite              | Gemini 3.5 Flash Lite                   | active   | 是   | minimal / low / medium / high        | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-07-21 |
| gemini-3.6-flash                   | Gemini 3.6 Flash                        | active   | 是   | minimal / low / medium / high        | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-07-21 |
| gemini-3.8-flash                   | Gemini 3.8 Flash                        | active   | 是   | low / medium / high                  | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-02 |
| gemini-4-argon                     | Gemini 4 Argon                          | active   | 是   | low / medium / high                  | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-10-13 |
| gemini-4-carbon                    | Gemini 4 Carbon                         | active   | 是   | low / medium / high                  | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-11-10 |
| gemini-4-hydrogen                  | Gemini 4 Hydrogen                       | active   | 是   | low / medium / high / xhigh          | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-11-12 |
| gemini-4-neon                      | Gemini 4 Neon                           | active   | 是   | low / medium / high / xhigh          | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-11-18 |
| gemini-flash-latest                | Gemini Flash Latest                     | active   | 是   | low / medium / high                  | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-02 |
| gemini-flash-lite-latest           | Gemini Flash-Lite Latest                | active   | 是   | minimal / low / medium / high        | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-07-21 |
| gemini-pro-latest                  | Gemini 3.1 Pro Preview                  | active   | 是   | low / medium / high                  | —                              | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-02-19 |
| gemma-4-26b-a4b-it                 | Gemma 4 26B A4B IT                      | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片                      | 结构化输出、原生联网搜索 | 2026-04-02 |
| gemma-4-31b-it                     | Gemma 4 31B IT                          | active   | 是   | 开关：thinking.type=enabled/disabled | 可以：`thinking.type=disabled` | 文字、图片                      | 结构化输出、原生联网搜索 | 2026-04-02 |

## xAI Grok（xai）

### xAI（xai，7 个）

| 模型编号                     | 名称                      | 生命周期 | 推理 | 推理参数                           | 关闭思考 | 多模态能力          | 原生能力                 | 更新时间   |
| ---------------------------- | ------------------------- | -------- | ---- | ---------------------------------- | -------- | ------------------- | ------------------------ | ---------- |
| grok-4.20-0309-non-reasoning | Grok 4.20 (Non-Reasoning) | active   | 否   | —                                  | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-03-09 |
| grok-4.20-0309-reasoning     | Grok 4.20 (Reasoning)     | active   | 是   | 档位式（档位未公布）               | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-03-09 |
| grok-4.20-multi-agent-0309   | Grok 4.20 Multi-Agent     | active   | 是   | low / medium / high / xhigh        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-03-09 |
| grok-4.3                     | Grok 4.3                  | active   | 是   | none / low / medium / high / xhigh | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-04-17 |
| grok-4.5                     | Grok 4.5                  | active   | 是   | low / medium / high / xhigh        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-07-08 |
| grok-4.6                     | Grok 4.6                  | active   | 是   | low / medium / high / xhigh        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-08-12 |
| grok-4.7                     | Grok 4.7                  | active   | 是   | low / medium / high / xhigh        | —        | 文字、图片、PDF文档 | 结构化输出、原生联网搜索 | 2026-09-21 |

## Meta（meta）

### Meta Model API（meta，6 个）

| 模型编号        | 名称           | 生命周期 | 推理 | 推理参数                                    | 关闭思考 | 多模态能力                      | 原生能力                 | 更新时间   |
| --------------- | -------------- | -------- | ---- | ------------------------------------------- | -------- | ------------------------------- | ------------------------ | ---------- |
| muse-ember-1.0  | Muse Ember     | active   | 是   | minimal / low / medium / high / xhigh / max | 否       | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-11-09 |
| muse-ember-1.1  | Muse Ember 1.1 | active   | 是   | minimal / low / medium / high / xhigh / max | 否       | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-12-08 |
| muse-spark-1.1  | Muse Spark 1.1 | active   | 是   | minimal / low / medium / high / xhigh       | 否       | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-07-09 |
| muse-spark-1.2  | Muse Spark 1.2 | active   | 是   | minimal / low / medium / high / xhigh       | 否       | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-08-05 |
| muse-spark-1.3  | Muse Spark 1.3 | active   | 是   | minimal / low / medium / high / xhigh / max | 否       | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-09-02 |
| muse-wonder-1.0 | Muse Wonder    | preview  | 是   | minimal / low / medium / high / xhigh / max | 否       | 文字、图片、PDF文档、音频、视频 | 结构化输出、原生联网搜索 | 2026-10-12 |

以上为目录档位。[Messages 接口](https://dev.meta.ai/docs/protocols/messages)支持 low、medium、high、xhigh 四档。

---

以上明细列出 327 条语言模型记录（按渠道计），应用实际可选项以生成的目录快照为准。

## 聚合平台

聚合平台沿用上面各厂商的模型定义。只收录已匹配现有可选语言模型、支持文字输入输出的渠道记录。请求保留平台指定的模型 ID，包括路径、大小写和 `:free` 等后缀。模型能力和上下文长度取该平台自己的记录。

| 平台与官方文档                                                          | 渠道标识       | 可选记录 | 预设协议                  |
| ----------------------------------------------------------------------- | -------------- | -------: | ------------------------- |
| [OpenRouter](https://openrouter.ai/docs/quickstart)                     | openrouter     |      126 | Chat、Messages、Responses |
| [硅基流动中国站](https://docs.siliconflow.cn/docs/userguide/quickstart) | siliconflow-cn |       16 | Chat、Messages            |
| [硅基流动国际站](https://docs.siliconflow.com/en/userguide/quickstart)  | siliconflow    |       21 | Chat、Messages            |
| [AIHubMix](https://docs.aihubmix.com/en/api/Model-Mapping-Fallback)     | aihubmix       |       97 | Chat、Messages、Responses |
| [302.AI](https://doc.302.ai/3704971m0)                                  | 302ai          |       84 | Chat、Messages、Responses |
| [Vercel AI Gateway](https://vercel.com/docs/ai-gateway/sdks-and-apis)   | vercel         |      126 | Chat、Messages、Responses |
| [ZenMux](https://zenmux.ai/docs/guide/quickstart.html)                  | zenmux         |       63 | Chat、Messages、Responses |
| [OpenCode Zen（按量付费）](https://opencode.ai/docs/console/models/)    | opencode       |       63 | Chat、Messages、Responses |
| [OpenCode Go（订阅套餐）](https://opencode.ai/docs/console/go/)         | opencode-go    |       24 | Chat、Messages、Responses |

以上 620 条记录按渠道计数。每个协议的实际可用模型取决于平台与账号权限。

---

## 开发

从 Git（版本管理工具）仓库安装时，固定完整提交编号，安装准备阶段通过 `prepare`（安装准备脚本）编译已提交的快照并输出 `dist`。此阶段不刷新 models.dev，也不调用模型接口。包自身的编译依赖由仓库锁文件记录，消费方不需要复制源目录或使用自己的编译器构建本包。

包入口和类型入口均指向编译产物。干净仓库安装需要允许本包的准备脚本执行；安装失败时检查构建输出，不依赖本机已有 `dist`。维护人工规则时才运行下方的生成命令，普通安装与编译不生成新快照。

```bash
npm run build:catalog   # 抓取 models.dev 快照并生成 src/generated/catalog.ts
npm run refresh:catalog # 同上，忽略本地缓存强制重新拉取
npm run validate        # 校验生成物：引用完整性、唯一性、三态取值、排序确定性
npm run typecheck       # tsc --noEmit，覆盖 src / data / scripts / tests
npm test                # node --test，离线运行
npm run build           # 输出 dist
```

运行时零依赖，`devDependencies` 只有 TypeScript。脚本与测试都用 Node 原生跑 TypeScript，不需要 tsx / vitest。

## 许可

本包自身以 MIT 发布，见 [LICENSE](./LICENSE)。

数据来自 [models.dev](https://models.dev)，同样以 MIT 分发（Copyright (c) 2025 models.dev）。
快照在构建期抓取并编译进产物，发布出去的包运行时不联网、不依赖 models.dev 的在线服务。
