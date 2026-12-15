import {
  BASE,
  REASONING,
  type OfferingRule,
  type ProviderEndpointRule,
  type ProviderRule,
} from './registry.ts';

/**
 * MiniMax。三套接口（Responses / OpenAI 兼容 / Anthropic 兼容）的 tool_choice
 * 都只有 auto 与 none，因此 required 与指定函数记为明确不支持。
 *
 * 服务端工具目前只有 web_search，且仅在 Anthropic Messages API 与
 * OpenAI Responses API 上可用（OpenAI Chat Completions 不支持）。
 * 能力字段是渠道级的，因此记为该渠道支持。
 */
export const RULES: ProviderRule[] = [
  {
    providerId: 'minimax',
    patch: {
      ...BASE,
      tools: {
        parallel: 'supported',
        streaming: 'supported',
        choice: {
          auto: 'supported',
          none: 'supported',
          required: 'unsupported',
          specific: 'unsupported',
        },
      },
      promptCaching: 'supported',
      hostedTools: { webSearch: 'supported' },
      // M3 用 thinking.type=adaptive/disabled 开关思考，可关闭；M3.1-Flash 全系见 OFFERING_RULES
      reasoning: REASONING.toggleYes,
    },
    confidence: 'verified',
    source:
      'MiniMax 官方文档（platform.minimax.io / platform.minimaxi.com）：Responses、OpenAI 兼容与 Anthropic 兼容三处 tool_choice 取值都只有 auto 与 none，因此 required / 指定函数记为 unsupported；Responses 响应结构含 parallel_tool_calls（默认 true）；usage 含 cached_tokens 且请求支持 prompt_cache_key，故提示缓存记为 supported。另有「服务端工具」页：web_search 由服务端托管执行，Anthropic Messages API 用 {type:"web_search_20250305"}、Responses API 用 {type:"web_search"} 声明，一次请求内完成。该页明确「目前服务端工具仅提供 web_search」，未提代码执行，故 codeExecution 保持 unknown。工具流式增量文档未提，但经实测确认支持：Anthropic Messages 与 Responses 两个端点下 arguments 均分片返回',
  },
  {
    providerId: 'minimax-cn',
    patch: {
      ...BASE,
      tools: {
        parallel: 'supported',
        streaming: 'supported',
        choice: {
          auto: 'supported',
          none: 'supported',
          required: 'unsupported',
          specific: 'unsupported',
        },
      },
      promptCaching: 'supported',
      hostedTools: { webSearch: 'supported' },
      reasoning: REASONING.toggleYes,
    },
    confidence: 'verified',
    source:
      '同 MiniMax 国际站；依据 platform.minimaxi.com 的 Responses / Anthropic 兼容文档与「服务端工具（Server Tools）」页（Base URL 即 api.minimax.cn）。流式工具经 api.minimax.cn 实测为分片返回',
  },
];

/**
 * MiniMax 推理形态的例外。M3.1-Flash 全系（含 -Preview）改用 reasoning_effort 档位式，
 * 与 M3 的开关式不同；正式版与预览版同族，渠道能力沿用同一份档位表。
 * M4 与 M4-Highspeed 的思考常开、强度五档可调，不能再套用渠道默认的开关式。
 * 托管在 MiniMax 上的 DeepSeek-Flash 与自家模型不同：既能选档位，也能关闭思考。
 */
export const OFFERING_RULES: OfferingRule[] = [
  {
    providerId: 'minimax',
    // Highspeed 是 M4 的加速版，推理形态与 M4 相同（官方标注仅按量付费）
    match: /^MiniMax-M4(?:-Highspeed)?$/,
    patch: {
      reasoning: REASONING.effortNo,
      // 上游 models.dev 目前只标了 text/image；官方控制台写明 M4 原生多模态含视频
      input: ['text', 'image', 'video'],
    },
    confidence: 'verified',
    source:
      'MiniMax 官方 API 控制台的模型说明（solutions.minimaxi.com/debug/text）：M4 thinking 常开，思考强度 low / medium / high / xhigh / max 五档可调，默认 max；请求使用 reasoning_effort 参数。官方模型参数矩阵（platform.minimax.io/docs/guides/text-models-matrix）把 M4 与 M4-Highspeed 都标为 adaptive only、不支持关闭，Highspeed 另注仅按量付费。Vercel AI Gateway 的 M4 变更说明同样写明 reasoning 始终开启，降低强度只减少延迟与推理 token，不能关闭。同一控制台把 M4 标为原生多模态（文本 / 图像 / 视频），与上游仅标 text/image 不一致，按官方口径补上视频',
  },
  {
    providerId: 'minimax',
    match: /^DeepSeek-Flash$/i,
    patch: {
      reasoning: {
        supported: 'supported',
        // 档位与开关并存：档位决定深度，关闭走 thinking 开关
        forms: ['effort', 'toggle'],
        canDisable: 'yes',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
    },
    confidence: 'verified',
    source:
      'MiniMax 官方模型参数矩阵（platform.minimax.io/docs/guides/text-models-matrix）：托管在 MiniMax 上的第三方模型 DeepSeek-Flash（DeepSeek V4.1 Flash 1214）thinking 取 enabled / adaptive / disabled，默认开启、可关闭；思考深度走 output_config.effort / reasoning_effort / reasoning.effort，支持 low / medium / high / xhigh / max 五档，默认 high。上游 models.dev 只给出 low / high / max 且未标开关，按官方矩阵补齐',
  },
  {
    providerId: 'minimax',
    match: /^MiniMax-M3\.1-Flash(?:-Preview)?$/,
    patch: { reasoning: REASONING.effortUnknown },
    confidence: 'verified',
    source:
      'MiniMax 官方模型页：M3.1-Flash-Preview 用 reasoning_effort（low / medium / high / xhigh / max）档位，与 M3 的 thinking.type 开关式不同，官方未公布关闭方式；正式版 M3.1-Flash 的档位集合相同，按同族推断沿用',
  },
];

/**
 * MiniMax 四个渠道的协议根地址。OpenAI 兼容与 Responses 同根 /v1；
 * Anthropic 兼容根由上游默认映射给出（/anthropic/v1），此处只补另外两种协议。
 */
export const ENDPOINT_RULES: ProviderEndpointRule[] = [
  {
    providerId: 'minimax',
    protocolBaseURLs: {
      'chat-completions': 'https://api.minimax.io/v1',
      responses: 'https://api.minimax.io/v1',
    },
    confidence: 'verified',
    source:
      'MiniMax 官方文档（platform.minimax.io/docs/token-plan/other-tools）：OpenAI 兼容 Base URL 为 https://api.minimax.io/v1，Responses 端点 /v1/responses 与其同根；Anthropic 兼容根另见 /anthropic',
  },
  {
    providerId: 'minimax-cn',
    protocolBaseURLs: {
      'chat-completions': 'https://api.minimax.cn/v1',
      responses: 'https://api.minimax.cn/v1',
    },
    confidence: 'verified',
    source:
      'MiniMax 中国站官方文档（platform.minimaxi.com）：OpenAI 兼容 Base URL 为 https://api.minimax.cn/v1，Responses 端点 /v1/responses 与其同根',
  },
  {
    providerId: 'minimax-coding-plan',
    protocolBaseURLs: {
      'chat-completions': 'https://api.minimax.io/v1',
      responses: 'https://api.minimax.io/v1',
    },
    confidence: 'verified',
    source:
      'MiniMax M Plan 官方文档（platform.minimax.io/docs/token-plan/other-tools）：OpenAI 兼容 Base URL 为 https://api.minimax.io/v1，Codex 配置使用 wire_api=responses 与同根',
  },
  {
    providerId: 'minimax-cn-coding-plan',
    protocolBaseURLs: {
      'chat-completions': 'https://api.minimax.cn/v1',
      responses: 'https://api.minimax.cn/v1',
    },
    confidence: 'verified',
    source:
      'MiniMax 中国站 M Plan 官方文档（platform.minimaxi.com/docs/token-plan/other-tools）：OpenAI 兼容 Base URL 为 https://api.minimax.cn/v1，Responses 同根',
  },
];
