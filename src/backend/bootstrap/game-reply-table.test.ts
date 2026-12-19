import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrivateModel } from '../../harness/core/private-model.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import { replyTableName } from '../../shared/games/reply-table.ts';
import { withGameReplyPreview } from './game-reply-preview.ts';
import { withGameReplyTable } from './game-reply-table.ts';

const respond = 'plugin_0000000000000000_respond';
const table = { title: '预算', columns: ['项目', '金额'], rows: [['试点', '500']] };
const tableCall = { type: 'tool-call', id: 't1', name: replyTableName, input: table } as const;
const reply = { note: '先做试点' };
const submit = { type: 'tool-call', id: 'r1', name: respond, input: reply } as const;
const usage = {
  inputTokens: 100,
  outputTokens: 22,
  totalTokens: 122,
  reasoningTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
};

function ask(
  driver: ModelDriver,
  begin: Parameters<typeof withGameReplyTable>[1] = async () => assert.fail('不应追加模型请求'),
  preview: (text: string) => void = () => {},
  signal = new AbortController().signal,
) {
  const observed = withGameReplyPreview(driver, preview);
  return createPrivateModel(withGameReplyTable(observed, begin), signal).request({
    inheritCharacter: true,
    prompt: '下周的预算怎么分？',
    outputSchema: {
      type: 'object',
      properties: { note: { type: 'string' } },
      required: ['note'],
      additionalProperties: false,
    },
  });
}

test('私有表格先结算首轮再续答，只回传同编号回执和供应商原消息，正文用量独立', async () => {
  const previews: string[] = [];
  const assistant = {
    role: 'assistant',
    content: [
      { type: 'reasoning', text: '私有推理', providerOptions: { vendor: { signature: 'abc' } } },
      { type: 'tool-call', toolCallId: 't1', toolName: replyTableName, input: table },
    ],
  } satisfies import('ai').ModelMessage;
  let requests = 0;
  let booked = false;
  const lastUsage = { ...usage, inputTokens: 160, totalTokens: 182 };
  const result = await ask(
    {
      async *stream(input) {
        assert.equal(input.privateTask?.inheritCharacter, true);
        assert.equal(input.exclusiveTools, true);
        const names = input.tools!.map((t) => t.name);
        if (++requests === 1) {
          assert.deepEqual(names, [respond, replyTableName]);
          yield { type: 'text-delta', delta: '准备展示以下数据。' };
          yield { type: 'tool-input-start', id: 't1', name: replyTableName };
          yield { type: 'tool-input-delta', id: 't1', delta: '{"note":"不可预览的工具参数"}' };
          yield { type: 'tool-input-end', id: 't1' };
          yield tableCall;
          assert.equal(booked, false);
          yield {
            type: 'finish',
            finishReason: 'tool-calls',
            usage,
            responseMessages: [assistant],
          };
          return;
        }
        assert.equal(booked, true);
        assert.deepEqual(names, [respond]);
        assert.equal(input.messages.length, 3);
        assert.deepEqual(input.messages[1], assistant);
        assert.partialDeepStrictEqual(input.messages[2], {
          role: 'tool',
          content: [{ type: 'tool-result', toolCallId: 't1', toolName: replyTableName }],
        });
        assert.deepEqual(previews, []);
        yield { type: 'text-delta', delta: '{"note":"先做' };
        assert.deepEqual(previews, ['先做']);
        yield { type: 'text-delta', delta: '试点"}' };
        yield { type: 'finish', usage: lastUsage };
      },
    },
    async (accepted, cost) => {
      assert.deepEqual(accepted, table);
      assert.deepEqual(cost, [usage]);
      await Promise.resolve();
      booked = true;
    },
    (text) => previews.push(text),
  );
  assert.equal(requests, 2);
  assert.deepEqual(previews, ['先做', reply.note]);
  assert.deepEqual(result, { value: reply, usage: [lastUsage] });
});

test('直答、兼容文本与无工具模型仍在首段展示正文，不要求第二次请求', async () => {
  for (const mode of ['respond', 'text', 'unsupported']) {
    const previews: string[] = [];
    let requests = 0;
    const result = await ask(
      {
        toolsSupported: mode !== 'unsupported',
        async *stream(input) {
          requests++;
          assert.equal(input.tools!.length, mode === 'unsupported' ? 1 : 2);
          if (mode === 'respond') {
            yield { type: 'tool-input-start', id: 'r1', name: respond };
            yield { type: 'tool-input-delta', id: 'r1', delta: '{"note":"先做' };
            assert.deepEqual(previews, ['先做']);
            yield { type: 'tool-input-delta', id: 'r1', delta: '试点"}' };
            yield submit;
          } else {
            yield { type: 'text-delta', delta: '{"note":"先做' };
            assert.deepEqual(previews, ['先做']);
            yield { type: 'text-delta', delta: '试点"}' };
          }
          yield { type: 'finish' };
        },
      },
      undefined,
      (text) => previews.push(text),
    );
    assert.equal(requests, 1);
    assert.deepEqual(previews, ['先做', reply.note]);
    assert.deepEqual(result.value, reply);
  }
});

test('纠正时不再提供表工具，保留已有回执但不再次记账', async () => {
  for (const useTable of [true, false]) {
    let calls = 0;
    let bookings = 0;
    const result = await ask(
      {
        async *stream(input) {
          const first = ++calls === 1;
          assert.equal(input.tools!.length, first ? 2 : 1);
          if (first && useTable) {
            yield tableCall;
            yield { type: 'finish', responseMessages: [] };
            return;
          }
          if (useTable) {
            assert.equal(input.messages[1]?.role, 'assistant');
            assert.equal(input.messages[2]?.role, 'tool');
          }
          if (calls === (useTable ? 2 : 1)) yield { type: 'text-delta', delta: '{}' };
          else {
            assert.equal(input.messages.at(-1)?.role, 'user');
            yield submit;
          }
          yield { type: 'finish' };
        },
      },
      async () => {
        bookings++;
      },
    );
    assert.equal(bookings, useTable ? 1 : 0);
    assert.equal(calls, useTable ? 3 : 2);
    assert.deepEqual(result.value, reply);
  }
});

test('混用工具、重复调用、坏表格、截断和异常流均不发起续轮', async () => {
  const done: ModelEvent = { type: 'finish' };
  const cases: ModelEvent[][] = [
    [submit, tableCall, done],
    [tableCall, submit, done],
    [tableCall, tableCall, done],
    [{ ...tableCall, invalid: true }, done],
    [{ ...tableCall, input: { ...table, rows: [['少一列']] } }, done],
    [{ ...tableCall, input: { ...table, rows: [['试点', '500', '多一列']] } }, done],
    [{ ...tableCall, input: { ...table, rows: Array(11).fill(['试点', '500']) } }, done],
    [{ type: 'tool-input-start', id: 't1', name: replyTableName }, done],
    [tableCall],
    [tableCall, { type: 'finish', finishReason: 'length' }],
    [
      tableCall,
      {
        type: 'finish',
        responseMessages: [
          {
            role: 'assistant',
            content: [
              { type: 'tool-call', toolCallId: 'wrong', toolName: replyTableName, input: table },
            ],
          },
        ],
      },
    ],
    [tableCall, { type: 'error', code: 'request-failed' }],
    [tableCall, { type: 'aborted', reason: 'timeout' }],
  ];
  for (const events of cases) {
    let requests = 0;
    let bookings = 0;
    await assert.rejects(
      ask(
        {
          async *stream() {
            requests++;
            yield* events;
          },
        },
        async () => {
          bookings++;
        },
      ),
    );
    assert.equal(requests, 1);
    assert.equal(bookings, 0);
  }
});

test('续轮记账失败或取消立即停止，续轮拒绝二次出表', async () => {
  for (const mode of ['failed', 'cancel', 'again']) {
    let requests = 0;
    let bookings = 0;
    const controller = new AbortController();
    await assert.rejects(
      ask(
        {
          async *stream() {
            requests++;
            yield tableCall;
            yield { type: 'finish' };
          },
        },
        async () => {
          bookings++;
          if (mode === 'failed') throw new Error('booking-failed');
          if (mode === 'cancel') controller.abort();
        },
        undefined,
        controller.signal,
      ),
    );
    assert.equal(requests, mode === 'again' ? 2 : 1);
    assert.equal(bookings, 1);
  }
});
