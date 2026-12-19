import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrivateModel } from '../../harness/core/private-model.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import {
  approveProposalName,
  rejectProposalName,
  reviseProposalName,
  submitProposalName,
} from '../../shared/games/limea-world/chat-proposal.ts';
import { replyTableName } from '../../shared/games/reply-table.ts';
import { withGameReplyPreview } from './game-reply-preview.ts';
import { withGameReplyTools } from './game-reply-tools.ts';

const respond = 'plugin_0000000000000000_respond';
const table = { title: '预算', columns: ['项目', '金额'], rows: [['试点', '500']] };
const tableCall = { type: 'tool-call', id: 't1', name: replyTableName, input: table } as const;
const reply = { note: '先做试点' };
const submit = { type: 'tool-call', id: 'r1', name: respond, input: reply } as const;
const proposal = {
  author: 'product',
  title: '试点工具',
  description: '帮摄影师梳理待修的照片',
  readme: '## 内部验证计划\n访谈十位摄影师。',
  cost: 3000,
  price: 19,
  channel: 'forum',
} as const;
const draft = { proposal, note: reply.note };
const pitch = { type: 'tool-call', id: 'p1', name: submitProposalName, input: draft } as const;
const revision = {
  projectId: 1,
  changes: { cost: 2000, readme: proposal.readme },
  note: reply.note,
};
const revise = { type: 'tool-call', id: 'p2', name: reviseProposalName, input: revision } as const;
const decision = { projectId: 1, note: reply.note };
const approve = {
  type: 'tool-call',
  id: 'p3',
  name: approveProposalName,
  input: decision,
} as const;
const reject = { ...approve, id: 'p4', name: rejectProposalName } as const;
const decisionActions = [
  { label: '批准', action: approve, handler: 'approveProposal' },
  { label: '驳回', action: reject, handler: 'rejectProposal' },
] as const;
const proposalActions = [
  { label: '提交', action: pitch, handler: 'submitProposal' },
  { label: '修改', action: revise, handler: 'reviseProposal' },
  ...decisionActions,
] as const;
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
  tools: Parameters<typeof withGameReplyTools>[1],
  preview: (text: string) => void = () => {},
  signal = new AbortController().signal,
) {
  const observed = withGameReplyPreview(driver, preview);
  return createPrivateModel(withGameReplyTools(observed, tools), signal).request({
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
    {
      async beginTableReply(accepted, cost) {
        assert.deepEqual(accepted, table);
        assert.deepEqual(cost, [usage]);
        await Promise.resolve();
        booked = true;
      },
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
      { beginTableReply: async () => assert.fail('不应追加模型请求') },
      (text) => previews.push(text),
    );
    assert.equal(requests, 1);
    assert.deepEqual(previews, ['先做', reply.note]);
    assert.deepEqual(result.value, reply);
  }
});

for (const { action, label, handler } of proposalActions) {
  test(label + '提案工具只在首轮提供，表格续轮和纠正只给正文工具', async () => {
    for (const useTable of [true, false]) {
      let calls = 0;
      let bookings = 0;
      const result = await ask(
        {
          async *stream(input) {
            const first = ++calls === 1;
            assert.deepEqual(
              input.tools!.map((t) => t.name),
              first ? [respond, replyTableName, action.name] : [respond],
            );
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
        {
          async beginTableReply() {
            bookings++;
          },
          [handler]: () => assert.fail('不应' + label + '提案'),
        },
      );
      assert.equal(bookings, useTable ? 1 : 0);
      assert.equal(calls, useTable ? 3 : 2);
      assert.deepEqual(result.value, reply);
    }
  });
}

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
        {
          async beginTableReply() {
            bookings++;
          },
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
        {
          async beginTableReply() {
            bookings++;
            if (mode === 'failed') throw new Error('booking-failed');
            if (mode === 'cancel') controller.abort();
          },
        },
        undefined,
        controller.signal,
      ),
    );
    assert.equal(requests, mode === 'again' ? 2 : 1);
    assert.equal(bookings, 1);
  }
});

for (const { action, label, handler } of proposalActions) {
  test(label + '提案仅用一次额度，只预览外层正文，结束后才接收工具参数', async () => {
    for (const offerTable of [true, false]) {
      const drafts: unknown[] = [];
      const previews: string[] = [];
      let requests = 0;
      function accept(data: { note: string }) {
        drafts.push(data);
        return { note: data.note };
      }
      const result = await ask(
        {
          async *stream(input) {
            requests++;
            const expected = offerTable
              ? [respond, replyTableName, action.name]
              : [respond, action.name];
            assert.deepEqual(
              input.tools!.map((t) => t.name),
              expected,
            );
            yield { type: 'tool-input-start', id: action.id, name: action.name };
            const prefix = JSON.stringify(action.input).split(',"note"')[0]!;
            yield { type: 'tool-input-delta', id: action.id, delta: prefix };
            assert.deepEqual(previews, []);
            yield { type: 'tool-input-delta', id: action.id, delta: ',"note":"先做' };
            assert.deepEqual(previews, ['先做']);
            yield { type: 'tool-input-delta', id: action.id, delta: '试点"}' };
            yield { type: 'tool-input-end', id: action.id };
            yield action;
            assert.deepEqual(drafts, []);
            yield { type: 'finish', finishReason: 'tool-calls', usage };
          },
        },
        {
          ...(offerTable ? { beginTableReply: async () => assert.fail('不应追加模型请求') } : {}),
          [handler]: accept,
        },
        (text) => previews.push(text),
      );
      assert.equal(requests, 1);
      assert.deepEqual(previews, ['先做', reply.note]);
      assert.deepEqual(drafts, [action.input]);
      assert.deepEqual(result, { value: reply, usage: [usage] });
    }
  });
}

test('同一发言不能同时注册多个提案工具', () => {
  const driver: ModelDriver = {
    async *stream() {
      yield submit;
    },
  };
  const accept = () => reply;
  for (const [index, first] of proposalActions.entries())
    for (const second of proposalActions.slice(index + 1))
      assert.throws(
        () => withGameReplyTools(driver, { [first.handler]: accept, [second.handler]: accept }),
        /game-reply-conflicting-tools/,
      );
});

for (const { action, label, handler } of decisionActions) {
  test('模型在制表续轮或纠正时强行调用' + label + '工具会被拒绝', async () => {
    for (const useTable of [true, false]) {
      let requests = 0;
      let decisions = 0;
      await assert.rejects(
        ask(
          {
            async *stream() {
              if (++requests === 1)
                yield useTable ? tableCall : { type: 'text-delta', delta: '{}' };
              else yield action;
              yield { type: 'finish' };
            },
          },
          {
            async beginTableReply() {},
            [handler]() {
              decisions++;
              return reply;
            },
          },
        ),
        /game-reply-invalid-tool/,
      );
      assert.equal(requests, 2);
      assert.equal(decisions, 0);
    }
  });
}

async function expectRejectedCalls(
  handler: (typeof proposalActions)[number]['handler'],
  cases: ModelEvent[][],
) {
  for (const events of cases) {
    let accepted = 0;
    await assert.rejects(
      ask(
        {
          async *stream() {
            yield* events;
          },
        },
        {
          [handler]() {
            accepted++;
            return reply;
          },
          async beginTableReply() {
            accepted++;
          },
        },
      ),
    );
    assert.equal(accepted, 0);
  }
}

for (const { action, label, handler } of decisionActions) {
  test(label + '只接受编号和答复，拒绝改写提案、伪造、混用、重复和未完整结束的调用', async () => {
    const done: ModelEvent = { type: 'finish' };
    const cases: ModelEvent[][] = [
      [pitch, done],
      [revise, done],
      [action === approve ? reject : approve, done],
      [action, submit, done],
      [action, tableCall, done],
      [action, action, done],
      [action, { type: 'aborted', reason: 'cancelled' }],
      [action, { type: 'finish', finishReason: 'length' }],
      [{ ...submit, input: decision }, done],
      [{ type: 'text-delta', delta: JSON.stringify(decision) }, done],
    ];
    for (const fields of [
      { projectId: 0 },
      { projectId: 61 },
      { projectId: 1.5 },
      { note: ' ' },
      { note: '字'.repeat(361) },
      { cost: 2000 },
      { channel: 'video' },
      { status: 'active' },
      { changes: revision.changes },
    ])
      cases.push([{ ...action, input: { ...decision, ...fields } }, done]);
    await expectRejectedCalls(handler, cases);
  });
}

test('修改仅接受合法的原提案编号及非空变更，不能伪造审批、替换负责人或同时新建', async () => {
  const done: ModelEvent = { type: 'finish' };
  const cases: ModelEvent[][] = [
    [pitch, done],
    [approve, done],
    [reject, done],
    [revise, pitch, done],
    [revise, tableCall, done],
    [revise, revise, done],
    [revise, { type: 'aborted', reason: 'cancelled' }],
    [{ ...revise, input: { ...revision, projectId: 0 } }, done],
    [{ ...revise, input: { ...revision, projectId: 61 } }, done],
    [{ ...submit, input: revision }, done],
    [{ type: 'text-delta', delta: JSON.stringify(revision) }, done],
  ];
  for (const changes of [
    {},
    { cost: 999 },
    { cost: 2000, status: 'active' },
    { author: 'studio' },
    { readme: '' },
  ])
    cases.push([{ ...revise, input: { ...revision, changes } }, done]);
  await expectRejectedCalls('reviseProposal', cases);
});

test('混用、重复、截断、伪造、取消及不合规的提案不会触发接收回调', async () => {
  const done: ModelEvent = { type: 'finish' };
  const cases: ModelEvent[][] = [
    [approve, done],
    [reject, done],
    [pitch, tableCall, done],
    [tableCall, pitch, done],
    [pitch, submit, done],
    [pitch, pitch, done],
    [{ ...pitch, invalid: true }, done],
    [{ ...pitch, input: { ...draft, proposal: { ...proposal, readme: '' } } }, done],
    [{ ...pitch, input: { ...draft, projectId: 1 } }, done],
    [{ type: 'tool-input-start', id: pitch.id, name: submitProposalName }, done],
    [pitch],
    [pitch, { type: 'finish', finishReason: 'length' }],
    [pitch, { type: 'aborted', reason: 'cancelled' }],
    [pitch, { type: 'error', code: 'request-failed' }],
    [pitch, done, submit],
    [{ ...submit, input: draft }, done],
    [{ type: 'text-delta', delta: JSON.stringify(draft) }, done],
  ];
  await expectRejectedCalls('submitProposal', cases);
});
