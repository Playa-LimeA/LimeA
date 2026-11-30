import { APICallError } from 'ai';
import { redactImageData } from '../../shared/models/redact-image-data.ts';
import {
  emptyModelResponse,
  MODEL_RESPONSE_BODY_BYTES,
  type ModelFailure,
  type ModelResponse,
} from '../../shared/contracts/model-attempts.ts';

function bounded(value: string, bytes: number): string {
  const normalized = new TextDecoder().decode(new TextEncoder().encode(value));
  let length = 0;
  let size = 0;
  for (const character of normalized) {
    const next = new TextEncoder().encode(character).byteLength;
    if (size + next > bytes) break;
    size += next;
    length += character.length;
  }
  return normalized.slice(0, length);
}

export function createModelFailureCapture(
  secrets: readonly string[],
  detail: 'full' | 'metadata-only' = 'full',
) {
  const metadataOnly = detail === 'metadata-only';
  const redact = (text: string): string => {
    let result = redactImageData(text);
    for (const secret of secrets)
      if (secret) {
        result = result.replaceAll(secret, '[redacted]');
        result = result.replaceAll(JSON.stringify(secret).slice(1, -1), '[redacted]');
        result = result.replaceAll(encodeURIComponent(secret), '[redacted]');
      }
    return result
      .replace(/Bearer\s+[^\s"\\<>]+/gi, 'Bearer [redacted]')
      .replace(
        /("(?:authorization|proxy-authorization|api[-_]?key|access[-_]?token|cookie|set-cookie)"\s*:\s*)"(?:\\.|[^"\\])*"?/gi,
        '$1"[redacted]"',
      );
  };
  return {
    response: emptyModelResponse(),
    failure: null as ModelFailure | null,
    observeResponse(url: string, response: Response, method: string) {
      const parsed = new URL(url);
      const rawDelay = response.headers.get('retry-after-ms');
      const after = response.headers.get('retry-after');
      const milliseconds =
        rawDelay != null && /^\d+(?:\.\d+)?$/.test(rawDelay.trim())
          ? Number(rawDelay)
          : after && /^\d+(?:\.\d+)?$/.test(after.trim())
            ? Number(after) * 1000
            : after
              ? Date.parse(after) - Date.now()
              : NaN;
      const requestId = response.headers.get('x-request-id') ?? response.headers.get('request-id');
      this.response = {
        ...this.response,
        method: bounded(method, 16),
        url: bounded(redact(parsed.origin + parsed.pathname), 4096),
        statusCode: response.status,
        requestId: metadataOnly ? null : bounded(redact(requestId ?? ''), 256) || null,
        contentType: metadataOnly
          ? null
          : bounded(redact(response.headers.get('content-type') ?? ''), 256) || null,
        retryAfterMs: Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : null,
        respondedAt: Date.now(),
      };
    },
    inspect(error: unknown, fallbackCode = 'request-failed'): ModelFailure {
      const records: Record<string, unknown>[] = [];
      const seen = new Set<unknown>();
      let cursor = error;
      while (cursor && typeof cursor === 'object' && !seen.has(cursor) && records.length < 8) {
        seen.add(cursor);
        records.push(cursor as Record<string, unknown>);
        cursor = (cursor as { cause?: unknown }).cause;
      }
      const sdk = records.find((value) => APICallError.isInstance(value));
      const body = typeof sdk?.['responseBody'] === 'string' ? sdk['responseBody'] : null;
      let parsed: Record<string, unknown> | null = null;
      if (body && body.length <= 65536) {
        try {
          const json: unknown = JSON.parse(body);
          if (json && typeof json === 'object') parsed = json as Record<string, unknown>;
        } catch {
          /* 非结构化错误按纯文本处理。 */
        }
      }
      const sdkData = sdk?.['data'];
      let candidate: unknown =
        parsed?.['error'] ??
        (sdkData && typeof sdkData === 'object'
          ? (sdkData as Record<string, unknown>)['error']
          : null) ??
        records.find((value) => 'error' in value)?.['error'] ??
        records.find((value) => 'code' in value || 'type' in value || 'message' in value);
      for (
        let depth = 0;
        depth < 3 && candidate && typeof candidate === 'object' && 'error' in candidate;
        depth++
      )
        candidate = (candidate as Record<string, unknown>)['error'];
      const data =
        candidate && typeof candidate === 'object' ? (candidate as Record<string, unknown>) : {};
      const rawProviderCode = String(data['code'] ?? data['type'] ?? '');
      const providerCode = rawProviderCode.toLowerCase();
      const message =
        !metadataOnly && typeof data['message'] === 'string'
          ? bounded(redact(data['message']), 2048)
          : null;
      const code = String(
        records.map((value) => value['code']).find((value) => typeof value === 'string') ??
          records
            .map((value) =>
              typeof value['message'] === 'string'
                ? /^net::(ERR_[A-Z0-9_]+)$/.exec(value['message'])?.[1]
                : undefined,
            )
            .find(Boolean) ??
          '',
      );
      const status =
        typeof sdk?.['statusCode'] === 'number' ? sdk['statusCode'] : this.response.statusCode;
      let category: ModelFailure['category'] = 'unknown';
      let retryable = false;
      if (
        [
          'insufficient_quota',
          'quota_exceeded',
          'insufficient_balance',
          'credit_balance_too_low',
          'billing_hard_limit_reached',
        ].includes(providerCode) ||
        status === 402
      )
        category = 'quota';
      else if (
        ['context_length_exceeded', 'context_window_exceeded', 'prompt_too_long'].includes(
          providerCode,
        )
      )
        category = 'context-limit';
      else if (
        status === 401 ||
        status === 403 ||
        ['authentication_error', 'invalid_api_key', 'permission_denied'].includes(providerCode)
      )
        category = 'authentication';
      else if (
        [400, 404, 405, 413, 422].includes(status ?? 0) ||
        fallbackCode === 'invalid-request'
      )
        category = 'invalid-request';
      else if (
        [
          'invalid-response',
          'unexpected-output',
          'streaming-unavailable',
          'tools-unavailable',
        ].includes(fallbackCode) ||
        status === 501 ||
        status === 505
      )
        category = 'protocol';
      else if (
        status === 429 ||
        providerCode === 'rate_limit_error' ||
        providerCode === 'rate_limit_exceeded'
      ) {
        category = 'rate-limit';
        retryable = true;
      } else if (
        [500, 502, 503, 504, 529].includes(status ?? 0) ||
        ['overloaded_error', 'server_error', 'service_unavailable_error'].includes(providerCode)
      ) {
        category = 'server';
        retryable = true;
      } else if (
        status === 408 ||
        [
          'ETIMEDOUT',
          'UND_ERR_CONNECT_TIMEOUT',
          'UND_ERR_HEADERS_TIMEOUT',
          'UND_ERR_BODY_TIMEOUT',
          'ERR_TIMED_OUT',
          'ERR_CONNECTION_TIMED_OUT',
        ].includes(code)
      ) {
        category = 'timeout';
        retryable = true;
      } else if (
        [
          'ECONNRESET',
          'EPIPE',
          'ECONNREFUSED',
          'UND_ERR_SOCKET',
          'EAI_AGAIN',
          'ERR_CONNECTION_RESET',
          'ERR_CONNECTION_CLOSED',
          'ERR_CONNECTION_REFUSED',
          'ERR_CONNECTION_ABORTED',
          'ERR_NETWORK_CHANGED',
          'ERR_PROXY_CONNECTION_FAILED',
        ].includes(code)
      ) {
        category = 'network';
        retryable = true;
      } else if (/CERT|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) category = 'tls';
      this.failure = {
        phase:
          fallbackCode === 'invalid-request' && this.response.statusCode === null
            ? 'configuration'
            : fallbackCode === 'invalid-response' || fallbackCode === 'unexpected-output'
              ? 'parse'
              : this.response.statusCode === null
                ? 'connect'
                : this.response.statusCode >= 400
                  ? 'response'
                  : 'stream',
        category,
        retryable,
        providerCode:
          !metadataOnly && rawProviderCode ? bounded(redact(rawProviderCode), 256) : null,
        message,
      };
      this.response.bodySource = body === null ? 'client' : 'provider';
      if (metadataOnly) {
        // 错误正文可能只回显提示中的一段，不能通过字符串脱敏完整移除。
        this.response.bodyOmitted = true;
        return this.failure;
      }
      const cause = records.findLast((value) => typeof value['name'] === 'string');
      this.failure.causeType = cause ? bounded(redact(String(cause['name'])), 128) : null;
      this.failure.causeCode = code ? bounded(redact(code), 256) : null;
      const raw =
        body ??
        (message ? JSON.stringify({ error: { code: this.failure.providerCode, message } }) : null);
      if (raw && raw.length <= 65536) {
        const safe = redact(
          parsed
            ? JSON.stringify(parsed, (key, value) =>
                /^(?:messages|prompt|input|instructions|request|request_body|history|headers|tools|tool_results|file_content|reasoning|signature|encrypted_content)$/i.test(
                  key,
                )
                  ? '[omitted]'
                  : value,
              )
            : raw,
        );
        this.response.body = bounded(safe, MODEL_RESPONSE_BODY_BYTES);
        this.response.bodyTruncated = this.response.body.length < safe.length;
      } else {
        // 超大原文不截取后脱敏：截断位置可能切开密钥或提示词，留下敏感前缀。
        this.response.bodyOmitted = true;
        this.response.bodyTruncated = Boolean(raw);
      }
      return this.failure;
    },
  };
}

export type ModelFailureCapture = ReturnType<typeof createModelFailureCapture>;
export type ModelResponseCapture = ModelResponse;
