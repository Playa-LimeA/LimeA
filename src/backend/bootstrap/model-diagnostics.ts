import type { ModelFactoryDependencies } from '../../integrations/models/model-factory.ts';
import { redactImageData } from '../../shared/models/redact-image-data.ts';

export type ModelDiagnosticLogger = (event: string, detail: unknown) => void;
type ModelFetch = NonNullable<ModelFactoryDependencies['fetch']>;
const MAX_BODY_LOG_BYTES = 64 * 1024;
const imageStages: Record<string, string> = {
  prepare: '准备请求',
  send: '发起请求',
  headers: '收到响应头',
  bytes: '已取得图片数据',
  saved: '已保存图片快照',
};

/** 只摘取思考控制字段，不记录消息、工具、密钥或自定义映射中的其他值。 */
function requestReasoning(body: BodyInit | null | undefined) {
  if (typeof body !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const input = parsed as Record<string, unknown>;
    const pick = (value: unknown, keys: readonly string[]) => {
      const fields: Record<string, string | number | boolean> = {};
      if (!value || typeof value !== 'object') return fields;
      for (const key of keys) {
        const field = (value as Record<string, unknown>)[key];
        if (
          typeof field === 'boolean' ||
          (typeof field === 'number' && Number.isSafeInteger(field) && field >= 0) ||
          (typeof field === 'string' && /^[\w./:@-]{1,256}$/.test(field))
        )
          fields[key] = field;
      }
      return fields;
    };
    const parameters: Record<string, unknown> = pick(input, [
      'reasoning_effort',
      'enable_thinking',
      'thinking_budget',
      'max_tokens',
      'max_output_tokens',
      'max_completion_tokens',
    ]);
    for (const [key, fields] of [
      ['thinking', ['type', 'budget_tokens']],
      ['reasoning', ['effort', 'summary']],
      ['output_config', ['effort']],
      ['chat_template_kwargs', ['enable_thinking']],
    ] as const) {
      const selected = pick(input[key], fields);
      if (Object.keys(selected).length) parameters[key] = selected;
    }
    return { model: pick(input, ['model']).model, parameters };
  } catch {
    return undefined;
  }
}

/** 面向终端阅读；分片、完整标识与堆栈只在详细模式输出。 */
function createCompactFormatter(context: Record<string, unknown>) {
  const responses = new Map<unknown, { status: unknown; body: string[] }>();
  let serverErrorShown = false;
  let previousError = '';
  const message = (value: unknown): string => {
    if (value && typeof value === 'object') {
      const error = value as Record<string, unknown>;
      return String(error.message ?? error.code ?? error.name ?? '未知错误');
    }
    return value === undefined ? '未知错误' : String(value);
  };
  return (event: string, detail: Record<string, unknown>): string | undefined => {
    const runId = detail.runId ?? context.runId;
    const id = String(runId ?? context.driverId ?? '').slice(0, 8);
    const group = runId ? `运行 ${id}` : context.driverId ? `模型 ${id}` : '后台';
    const label = `[${group}${detail.requestId === undefined ? '' : ` / 请求 ${String(detail.requestId)}`}]`;
    let text: string;
    switch (event) {
      case 'image.lookup':
      case 'image.generation': {
        const lookup = event === 'image.lookup';
        const label = lookup ? '模型查询' : '生成';
        const parts = [`[生图/${label} ${String(detail.id ?? '?').slice(0, 8)}]`];
        if (detail.phase === 'failed') {
          const reason =
            detail.outcome === 'timeout'
              ? '等待超时'
              : detail.outcome === 'cancelled'
                ? '已取消'
                : '调用失败';
          parts.push(reason, '最后阶段=' + imageStages[String(detail.lastPhase)]);
        } else if (detail.phase === 'result') {
          parts.push('查询结束', String(detail.outcome));
        } else parts.push(imageStages[String(detail.phase)] ?? '未知阶段');
        if (detail.route) parts.push(String(detail.route));
        if (detail.code) parts.push(String(detail.code));
        if (detail.status !== undefined) parts.push('HTTP ' + String(detail.status));
        if (detail.hasRequestId !== undefined)
          parts.push(detail.hasRequestId ? '有服务端请求号' : '无服务端请求号');
        if (detail.bytes !== undefined) parts.push(String(detail.bytes) + ' 字节');
        if (detail.width !== undefined && detail.height !== undefined)
          parts.push(String(detail.width) + '×' + String(detail.height));
        parts.push(String(detail.elapsedMs) + ' ms');
        return parts.join(' · ');
      }
      case 'backend.ready-for-diagnostics':
        text = '模型诊断已开启（摘要模式）';
        break;
      case 'run.start':
        text = `开始 · ${String(detail.model)}`;
        break;
      case 'run.model-step':
        text = `模型调用 · 第 ${Number(detail.stepOrdinal) + 1} 步`;
        break;
      case 'reasoning.selection':
        text = `思考选择 · ${String(detail.model)} · ${String(detail.protocol)} · 界面提交=${String(detail.requestedLevel ?? '未指定')} → 应用档位=${String(detail.level ?? '接口默认')} · ${detail.source === 'custom' ? '自定义映射' : '模型目录'}`;
        break;
      case 'run.project-instructions-skipped':
        text = `项目约定未加入请求 · ${String(detail.reason)}`;
        break;
      case 'http.reasoning':
        text = `实际思考参数 · ${String(detail.model ?? context.model ?? '未知模型')} · ${JSON.stringify(detail.parameters)}`;
        break;
      case 'reasoning.first-chunk':
        text = '已收到首个思考片段';
        break;
      case 'reasoning.summary':
        text = `思考结果 · 收到 ${String(detail.reasoningChunks)} 个片段 / ${String(detail.reasoningCharacters)} 字符 · 正文 ${String(detail.textCharacters)} 字符 · 适配后思考用量=${String(detail.reasoningTokens ?? '未提供')} token`;
        break;
      case 'http.reasoning-response':
        text = `原始思考返回 · ${detail.complete ? '完整响应' : '部分响应'} · ${String(detail.reasoningChunks)} 个片段 / ${String(detail.reasoningCharacters)} 字符 · 服务端原始思考用量=${String(detail.reasoningTokens ?? '未提供')} token`;
        break;
      case 'http.request':
        responses.set(detail.requestId, { status: undefined, body: [] });
        serverErrorShown = false;
        previousError = '';
        text = `${String(detail.method)} ${String(detail.url)}`;
        break;
      case 'http.response': {
        const response = responses.get(detail.requestId);
        if (response) response.status = detail.status;
        text = `HTTP ${String(detail.status)} ${String(detail.statusText ?? '')} · ${String(detail.elapsedMs)} ms`;
        break;
      }
      case 'http.body':
        if (Number(responses.get(detail.requestId)?.status) >= 400)
          responses.get(detail.requestId)?.body.push(String(detail.text));
        return;
      case 'http.end': {
        const response = responses.get(detail.requestId);
        responses.delete(detail.requestId);
        if (response && Number(response.status) >= 400 && response.body.length) {
          const body = response.body.join('\n');
          try {
            const parsed = JSON.parse(body) as Record<string, unknown>;
            const error = parsed.error ?? parsed;
            const code =
              error && typeof error === 'object'
                ? ((error as Record<string, unknown>).code ??
                  (error as Record<string, unknown>).type)
                : undefined;
            text = `服务端错误${code ? `（${String(code)}）` : ''}：${message(error)}`;
          } catch {
            text = `服务端错误：${body}`;
          }
          serverErrorShown = true;
        } else if (response && Number(response.status) >= 400) return;
        else text = `响应结束 · ${String(detail.bytes)} 字节 · ${String(detail.elapsedMs)} ms`;
        break;
      }
      case 'http.body-truncated':
        text = `响应日志达到 ${String(detail.limitBytes)} 字节上限，后续内容省略`;
        break;
      case 'http.cancel':
        responses.delete(detail.requestId);
        return;
      case 'http.request-error':
      case 'http.read-error':
        responses.delete(detail.requestId);
        previousError = message(detail.error);
        text = `${event === 'http.request-error' ? '请求失败' : '响应读取失败'}：${previousError}`;
        break;
      case 'sdk.error':
      case 'sdk.catch': {
        const error = detail.error as Record<string, unknown> | undefined;
        if (serverErrorShown && Number(error?.statusCode) >= 400) return;
        const reason = message(error);
        if (reason === previousError) return;
        previousError = reason;
        text = `模型错误：${reason}`;
        break;
      }
      case 'sdk.close':
        if (detail.timeout) text = '模型请求超时';
        else if (
          detail.lastPartType &&
          !['finish', 'error', 'abort'].includes(String(detail.lastPartType))
        )
          text = `流提前结束 · 最后事件 ${String(detail.lastPartType)}`;
        else return;
        break;
      case 'sdk.stream-ended-without-finish':
        text = '响应流缺少完成标记';
        break;
      case 'run.tool-state':
        if (
          !['succeeded', 'failed', 'unknown', 'cancelled', 'awaiting-approval'].includes(
            String(detail.status),
          )
        )
          return;
        text = `工具 ${String(detail.executionId).slice(0, 8)} · ${String(detail.status)}${detail.errorCode ? ` · ${String(detail.errorCode)}` : ''}`;
        break;
      case 'run.saved-terminal': {
        const statuses: Record<string, string> = {
          completed: '完成',
          failed: '失败',
          cancelled: '已取消',
          interrupted: '已中断',
        };
        const status = statuses[String(detail.status)];
        text = `${status ?? String(detail.status)}${detail.errorCode ? ` · ${String(detail.errorCode)}` : ''}`;
        break;
      }
      case 'run.catch':
      case 'run.save-output-error':
      case 'run.load-history-error':
      case 'run.begin-tool-error':
      case 'run.finish-storage-error':
        text = `${event}：${message(detail.error)}`;
        break;
      default:
        return;
    }
    return `${label} ${text.length > 2000 ? `${text.slice(0, 2000)}…（摘要已截断）` : text}`;
  };
}

/** 只供终端诊断；不序列化 SDK 错误中的请求体、认证头或厂商实例。 */
export function createModelDiagnosticLogger(
  secrets: readonly string[] = [],
  context: Record<string, unknown> = {},
  write: (line: string) => void = console.error,
  mode: 'compact' | 'verbose' = process.env['LIMEA_MODEL_HTTP_DEBUG'] === 'verbose'
    ? 'verbose'
    : 'compact',
): ModelDiagnosticLogger {
  const compact = createCompactFormatter(context);
  return (event, detail) => {
    try {
      let line = JSON.stringify(
        { time: new Date().toISOString(), ...context, event, detail },
        (key, value: unknown) => {
          if (
            /^(?:authorization|proxy-authorization|x-goog-api-key|api[-_]?key|access[-_]?token|cookie|set-cookie|requestBodyValues|requestHeaders)$/i.test(
              key,
            )
          )
            return '[redacted]';
          if (typeof value === 'string') return redactImageData(value);
          if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[binary omitted]';
          if (value instanceof Error) {
            const error = value as Error & {
              code?: unknown;
              statusCode?: unknown;
              responseBody?: unknown;
            };
            return {
              name: error.name,
              message: error.message,
              stack: error.stack,
              code: error.code,
              statusCode: error.statusCode,
              responseBody: error.responseBody,
              cause: error.cause,
            };
          }
          return value;
        },
      );
      for (const secret of secrets) {
        if (!secret) continue;
        line = line.replaceAll(secret, '[redacted]');
        line = line.replaceAll(JSON.stringify(secret).slice(1, -1), '[redacted]');
      }
      line = line.replace(/Bearer\s+[^\s"\\]+/gi, 'Bearer [redacted]');
      if (mode === 'verbose') write(`[LimeA model-debug] ${line}`);
      else {
        const safe = JSON.parse(line) as { event: string; detail: Record<string, unknown> };
        const output = compact(safe.event, safe.detail);
        if (output) {
          const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
          write(`[${time}] ${output}`);
        }
      }
    } catch {
      // 诊断失败不能改变原运行结果。
    }
  };
}

/** 旁路记录被消费的响应字节；不克隆响应、不预读，也不改变超时或重试。 */
export function withModelHttpDiagnostics(
  fetch: ModelFetch = globalThis.fetch,
  diagnose: ModelDiagnosticLogger,
): ModelFetch {
  let nextRequest = 0;
  return async (input, init) => {
    const requestId = ++nextRequest;
    const startedAt = Date.now();
    const url = new URL(input instanceof Request ? input.url : String(input));
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const report = (event: string, detail: Record<string, unknown> = {}) => {
      try {
        diagnose(event, { requestId, elapsedMs: Date.now() - startedAt, ...detail });
      } catch {
        // 诊断接收方失败不能中断原 HTTP 请求。
      }
    };
    report('http.request', {
      method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
      url: `${url.origin}${url.pathname}`,
    });
    const reasoning = requestReasoning(init?.body);
    if (reasoning) report('http.reasoning', reasoning);
    const onAbort = () => report('http.abort', { reason: signal?.reason });
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    let response: Response;
    try {
      response = await fetch(input, init);
    } catch (error) {
      report('http.request-error', { error, aborted: signal?.aborted });
      cleanup();
      throw error;
    }
    report('http.response', {
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(
        ['content-type', 'x-request-id', 'request-id', 'traceparent', 'retry-after'].flatMap(
          (name) => (response.headers.has(name) ? [[name, response.headers.get(name)]] : []),
        ),
      ),
    });
    if (!response.body) {
      report('http.end', { bytes: 0 });
      cleanup();
      return response;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let loggedBytes = 0;
    let pending = '';
    let truncated = false;
    const eventStream = response.headers.get('content-type')?.includes('text/event-stream');
    const rawReasoning = {
      reasoningChunks: 0,
      reasoningCharacters: 0,
      reasoningTokens: null as number | null,
    };
    let parsedEvent = false;
    let incompleteEvent = false;
    let reasoningReported = false;
    const record = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
    const observeLine = (line: string) => {
      if (!eventStream || !line.startsWith('data:')) return;
      const json = line.slice(5).trim();
      if (json === '[DONE]') return;
      try {
        const data = record(JSON.parse(json));
        if (!data) return;
        parsedEvent = true;
        const usage = record(data.usage ?? record(data.response)?.usage);
        const tokens =
          record(usage?.completion_tokens_details)?.reasoning_tokens ??
          record(usage?.output_tokens_details)?.reasoning_tokens;
        if (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0)
          rawReasoning.reasoningTokens = tokens;
        const texts: unknown[] = Array.isArray(data.choices)
          ? data.choices.map((choice: unknown) => {
              const delta = record(record(choice)?.delta);
              return delta?.reasoning_content ?? delta?.reasoning;
            })
          : [];
        if (
          typeof data.type === 'string' &&
          ['response.reasoning_text.delta', 'response.reasoning_summary_text.delta'].includes(
            data.type,
          )
        )
          texts.push(data.delta);
        for (const text of texts) {
          if (typeof text !== 'string' || !text.length) continue;
          rawReasoning.reasoningChunks++;
          rawReasoning.reasoningCharacters += text.length;
        }
      } catch {
        // 多行或非 JSON 的数据不猜测；统计明确标为部分响应。
        incompleteEvent = true;
      }
    };
    const reportReasoning = (complete: boolean) => {
      if (!eventStream || reasoningReported) return;
      reasoningReported = true;
      report('http.reasoning-response', {
        ...rawReasoning,
        complete: complete && parsedEvent && !truncated && !incompleteEvent,
      });
    };
    const flushLines = (text: string, final = false) => {
      pending += text;
      let newline: number;
      while ((newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline).replace(/\r$/, '');
        pending = pending.slice(newline + 1);
        if (line) {
          observeLine(line);
          report('http.body', { text: line });
        }
      }
      if (final && pending) {
        observeLine(pending);
        report('http.body', { text: pending });
        pending = '';
      }
    };
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            const next = await reader.read();
            if (next.done) {
              if (!truncated) flushLines(decoder.decode(), true);
              reportReasoning(true);
              report('http.end', { bytes, truncated });
              cleanup();
              controller.close();
              return;
            }
            bytes += next.value.byteLength;
            if (!truncated) {
              const remaining = MAX_BODY_LOG_BYTES - loggedBytes;
              const preview = next.value.subarray(0, remaining);
              loggedBytes += preview.byteLength;
              flushLines(decoder.decode(preview, { stream: true }));
              if (next.value.byteLength > remaining) {
                truncated = true;
                pending = '';
                report('http.body-truncated', { limitBytes: MAX_BODY_LOG_BYTES });
              }
            }
            controller.enqueue(next.value);
          } catch (error) {
            reportReasoning(false);
            report('http.read-error', { error, bytes, aborted: signal?.aborted });
            cleanup();
            controller.error(error);
          }
        },
        async cancel(reason) {
          reportReasoning(false);
          report('http.cancel', { reason, bytes });
          cleanup();
          await reader.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}
