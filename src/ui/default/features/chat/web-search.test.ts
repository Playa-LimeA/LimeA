import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ChatConversationSnapshot,
  ChatMessagePart,
} from '../../../../shared/contracts/chat.ts';
import { summarizeToolResult, type ToolResult } from '../../../../shared/contracts/tools/tool.ts';
import { ConversationView } from './message-events.ts';

for (const name of ['WebFetch', 'WebSearch'] as const) {
  test(`${name} 的摘要可重建界面，不把缺省正文或来源列表误判为协议错误`, async () => {
    const result: ToolResult =
      name === 'WebFetch'
        ? {
            type: 'web-fetch',
            url: 'https://example.com/',
            finalUrl: 'https://example.com/',
            status: 200,
            title: 'Page',
            siteName: null,
            byline: null,
            excerpt: null,
            content: '正文',
            contentBytes: 6,
            bodyTruncated: false,
            redirectBlocked: false,
            redirectUrl: null,
          }
        : {
            type: 'web-search',
            query: 'query',
            providerId: 'test.source',
            providerName: 'Test',
            providerVersion: '1',
            configRevision: 1,
            sources: [{ title: 'Source', url: 'https://example.com/' }],
            truncated: false,
          };
    const input =
      name === 'WebFetch' ? { url: 'https://example.com/' } : { query: 'query', max_results: 5 };
    const part: ChatMessagePart = {
      partId: 'part',
      ordinal: 0,
      kind: 'tool',
      text: JSON.stringify(input),
      state: 'complete',
      startedAt: 1,
      endedAt: 2,
      tool: {
        executionId: 'execution',
        stepId: 'step',
        callId: 'call',
        name,
        status: 'succeeded',
        input,
        inputText: JSON.stringify(input),
        result: summarizeToolResult(result),
        startedAt: 1,
        finishedAt: 2,
      },
    };
    const snapshot: ChatConversationSnapshot = {
      sessionId: 'session',
      subscriptionId: 'subscription',
      epoch: 'epoch',
      sequence: 1,
      activeRun: null,
      messages: {
        nextCursor: null,
        items: [
          {
            messageId: 'message',
            sessionId: 'session',
            runId: 'run',
            sequence: 2,
            role: 'assistant',
            status: 'partial',
            revision: 1,
            preview: '',
            contentLength: 0,
            createdAt: 1,
            updatedAt: 2,
            content: '',
            parts: [part],
          },
        ],
      },
    };
    const view = new ConversationView(snapshot);
    try {
      await view.initialize();
      assert.deepEqual(view.getMessages()[0]?.parts[0], part);
    } finally {
      view.close();
    }
  });
}
