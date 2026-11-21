import assert from 'node:assert/strict';
import test from 'node:test';
import { createEventSourceResponseHandler } from '@ai-sdk/provider-utils';
import { APICallError } from 'ai';
import { z } from 'zod';
import { createModelFailureCapture } from './model-failure.ts';

test('Chromium 网络错误记录原因并沿用保守重试分类', () => {
  const cases = [
    ['ERR_CONNECTION_TIMED_OUT', 'timeout', true],
    ['ERR_CONNECTION_RESET', 'network', true],
    ['ERR_CERT_AUTHORITY_INVALID', 'tls', false],
    ['ERR_TUNNEL_CONNECTION_FAILED', 'unknown', false],
  ] as const;
  for (const [code, category, retryable] of cases) {
    const capture = createModelFailureCapture([]);
    const failure = capture.inspect(
      new Error('fetch failed', { cause: new Error(`net::${code}`) }),
    );
    assert.equal(failure.phase, 'connect');
    assert.equal(failure.causeCode, code);
    assert.equal(failure.category, category);
    assert.equal(failure.retryable, retryable);
  }
});

test('流连接异常与供应商正文有独立来源，并只保留脱敏原因字段', async () => {
  const capture = createModelFailureCapture(['private-value']);
  let sent = false;
  const response = new Response(
    new ReadableStream({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new TextEncoder().encode('data: {"delta":"sample"}\n\n'));
        } else
          controller.error(
            new TypeError('private-value', {
              cause: Object.assign(new Error('private-value'), { code: 'UND_ERR_SOCKET' }),
            }),
          );
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
  capture.observeResponse('https://example.test/messages', response, 'POST');
  const { value } = await createEventSourceResponseHandler(z.unknown())({
    response,
    url: 'https://example.test/messages',
    requestBodyValues: {},
  });
  await assert.rejects(
    async () => {
      for await (const chunk of value) assert.equal(chunk.success, true);
    },
    (error: unknown) => {
      capture.inspect(error);
      assert.equal(capture.failure?.category, 'network');
      assert.equal(capture.failure?.causeCode, 'UND_ERR_SOCKET');
      assert.equal(capture.failure?.causeType, 'Error');
      assert.equal(capture.response.bodySource, 'client');
      assert.match(capture.response.body!, /Failed to process successful response/);
      assert.doesNotMatch(JSON.stringify(capture), /private-value/);
      return true;
    },
  );
  const provider = createModelFailureCapture(['private-value']);
  provider.inspect(
    new APICallError({
      message: 'provider failed',
      url: 'https://example.test',
      requestBodyValues: {},
      statusCode: 503,
      responseBody: '{"error":{"message":"private-value","code":"server_error"}}',
    }),
  );
  assert.equal(provider.response.bodySource, 'provider');
  assert.match(provider.response.body!, /\[redacted\]/);
});
