import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderMetadata } from 'ai';
import {
  activeConversationTurn,
  conversationTurns,
  turnPreview,
  TURN_PREVIEW_CHAR_LIMIT,
} from '../../../../../out/execution/ui/default/features/chat/turn-navigation.js';
import {
  CONVERSATION_FRAME_BUFFER_BYTES,
  CONVERSATION_FRAME_BUFFER_LIMIT,
  ConversationView,
  ConversationViewSubscription,
  REASONING_PREFERENCE_LIMIT,
  completedMessageActions,
  contextCompactionDisplayStatus,
  reasoningSummary,
  setReasoningPreference,
} from '../../../../../out/execution/ui/default/features/chat/message-events.js';
import type {
  ChatConversationSnapshot,
  ChatMessage,
  ChatMessagePart,
  ChatMessagePartState,
  ChatMessageStatus,
  ChatStreamFrame,
} from '../../../../shared/contracts/chat.ts';
import type { ContextCompactionProgress } from '../../../../shared/contracts/context-compaction.ts';
import type { ConversationTurn } from '../../../../../out/execution/ui/default/features/chat/turn-navigation.js';

const timeout = 5_000;
const part = (
  partId: string,
  kind: ChatMessagePart['kind'],
  ordinal: number,
  text: string,
  state: ChatMessagePartState = 'streaming',
): ChatMessagePart => ({
  partId,
  kind,
  ordinal,
  text,
  state,
  startedAt: 100,
  endedAt: state === 'streaming' ? null : 200,
});
const initialParts = [
  part('stable:reasoning:7', 'reasoning', 0, '只展示可见推理。', 'complete'),
  part('stable:text:19', 'text', 1, '前半段'),
];
function snapshot(): ChatConversationSnapshot {
  // activeRun 只声明被测实现读取的 runId；其余 ChatRun 字段与投影行为无关，补全反而改变 fixture。
  return {
    sessionId: 'session',
    subscriptionId: 'subscription',
    epoch: 'backend:one',
    sequence: 8,
    activeRun: { runId: 'run' },
    messages: {
      nextCursor: null,
      items: [
        {
          messageId: 'message',
          sessionId: 'session',
          runId: 'run',
          role: 'assistant',
          sequence: 2,
          revision: 3,
          status: 'partial',
          preview: '前半段',
          content: '前半段',
          contentLength: 3,
          createdAt: 100,
          updatedAt: 200,
          parts: structuredClone(initialParts),
        },
      ],
    },
  } as ChatConversationSnapshot;
}
function frame(
  chunks: ChatStreamFrame['chunks'],
  parts: ChatMessagePart[] = initialParts,
  patch: Partial<ChatStreamFrame> = {},
): ChatStreamFrame {
  return {
    type: 'message-stream',
    version: 1,
    sessionId: 'session',
    subscriptionId: 'subscription',
    epoch: 'backend:one',
    runId: 'run',
    messageId: 'message',
    fromSequence: 8,
    toSequence: 9,
    chunks,
    parts: parts.map(({ text: _text, ...description }) => description),
    status: 'partial',
    ...patch,
  };
}
function deferred() {
  return Promise.withResolvers<ChatConversationSnapshot>();
}

test('任务上下文在持久快照及后续实时输出中保留，显示正文独立', async () => {
  const initial = snapshot();
  const context = {
    type: 'knowledge',
    version: 1,
    action: 'ask',
    baseId: 'base_target',
    baseName: '项目资料',
  } as const;
  initial.messages.items.unshift({
    ...initial.messages.items[0],
    messageId: 'input',
    role: 'user',
    status: 'complete',
    content: '总结重点',
    sequence: 1,
    parts: [],
    inputContext: context,
  });
  const view = new ConversationView(initial);
  try {
    await view.initialize();
    assert.deepEqual(view.getMessages()[0].inputContext, context);
    await view.apply(frame([{ type: 'text-delta', id: 'stable:text:19', delta: '接续' }]));
    assert.equal(view.getMessages()[0].content, '总结重点');
    assert.deepEqual(view.getMessages()[0].inputContext, context);
  } finally {
    view.close();
  }
});

function compaction(patch: Partial<ContextCompactionProgress> = {}): ContextCompactionProgress {
  return {
    runId: 'run',
    sessionId: 'session',
    operationId: 'compaction-one',
    revision: 1,
    status: 'running',
    phase: 'material',
    completedBatches: 0,
    reusedBatches: 0,
    updatedAt: 200,
    ...patch,
  };
}

test('整理进度元数据逐批更新并在重载后保留终态，不进入消息正文', { timeout }, async () => {
  const initial = snapshot();
  const view = new ConversationView(initial);
  try {
    await view.initialize();
    await view.apply(frame([], initialParts, { contextCompaction: compaction() }));
    const running = compaction({ revision: 2, completedBatches: 3, reusedBatches: 2 });
    await view.apply(
      frame([], initialParts, { fromSequence: 9, toSequence: 10, contextCompaction: running }),
    );
    assert.deepEqual(view.getMessages()[0].contextCompaction, running);
    const completed = compaction({
      ...running,
      revision: 3,
      status: 'completed',
      phase: 'publishing',
    });
    await view.apply(
      frame([], initialParts, { fromSequence: 10, toSequence: 11, contextCompaction: completed }),
    );
    const message = view.getMessages()[0];
    assert.deepEqual(message.contextCompaction, completed);
    assert.deepEqual(message.parts, initialParts);
    assert.equal(message.content, initial.messages.items[0].content);
    const reloaded = new ConversationView({
      ...initial,
      sequence: 11,
      messages: { ...initial.messages, items: [message] },
    });
    try {
      await reloaded.initialize();
      assert.deepEqual(reloaded.getMessages()[0].contextCompaction, completed);
    } finally {
      reloaded.close();
    }
  } finally {
    view.close();
  }
});

test('整理进度拒绝跨运行归属与版本回退，坏元数据不会提前消费正文', { timeout }, async () => {
  const current = compaction({ revision: 4, completedBatches: 2 });
  for (const invalid of [
    compaction({ ...current, revision: 5, runId: 'other-run' }),
    compaction({ ...current, revision: 5, sessionId: 'other-session' }),
    compaction({ ...current, revision: 3 }),
    compaction({ ...current, operationId: 'other-operation' }),
    compaction({ ...current, completedBatches: 3 }),
    compaction({ ...current, revision: 5, reusedBatches: 3 }),
  ]) {
    const initial = snapshot();
    initial.messages.items[0].contextCompaction = current;
    const view = new ConversationView(initial);
    try {
      await view.initialize();
      const chunks: ChatStreamFrame['chunks'] = [
        { type: 'text-delta', id: 'stable:text:19', delta: '接续' },
      ];
      await assert.rejects(
        view.apply(frame(chunks, initialParts, { contextCompaction: invalid })),
        /invalid-stream/,
      );
      assert.deepEqual(view.getMessages()[0].contextCompaction, current);
      await view.apply(frame(chunks, initialParts, { contextCompaction: current }));
      assert.equal(view.getMessages()[0].content, '前半段接续');
    } finally {
      view.close();
    }
  }
});

test('切换会话后的迟到整理帧被忽略，同运行新的整理操作使用递增版本', { timeout }, async () => {
  const initial = snapshot();
  initial.messages.items[0].contextCompaction = compaction({ status: 'completed', revision: 4 });
  const view = new ConversationView(initial);
  try {
    await view.initialize();
    for (const identity of [{ sessionId: 'old-session' }, { subscriptionId: 'old-subscription' }])
      assert.equal(
        await view.apply(frame([], initialParts, { ...identity, contextCompaction: compaction() })),
        false,
      );
    assert.equal(view.getMessages()[0].contextCompaction?.status, 'completed');
    const nextOperation = compaction({ operationId: 'compaction-two', revision: 5 });
    await view.apply(frame([], initialParts, { contextCompaction: nextOperation }));
    assert.deepEqual(view.getMessages()[0].contextCompaction, nextOperation);
  } finally {
    view.close();
  }
});

test('历史快照与翻页拒绝属于其他运行的整理进度', { timeout }, async () => {
  const initial = snapshot();
  initial.messages.items[0].contextCompaction = compaction({ runId: 'other-run' });
  const invalid = new ConversationView(initial);
  try {
    await assert.rejects(invalid.initialize(), /invalid-stream/);
  } finally {
    invalid.close();
  }
  const view = new ConversationView(snapshot());
  try {
    await view.initialize();
    const older = {
      ...initial.messages.items[0],
      messageId: 'older',
      status: 'interrupted' as const,
    };
    assert.throws(() => view.prepend([older]), /invalid-stream/);
    assert.equal(view.getMessages().length, 1);
    const progress = compaction({ status: 'interrupted' });
    view.prepend([{ ...older, contextCompaction: progress }]);
    assert.deepEqual(view.getMessages()[0].contextCompaction, progress);
  } finally {
    view.close();
  }
});

test('消息结束时未收口的整理进度停止忙碌展示，失败与取消不被显示成完成', () => {
  const running = compaction();
  assert.equal(contextCompactionDisplayStatus(running, 'partial'), 'running');
  for (const messageStatus of ['complete', 'interrupted'] as const)
    assert.equal(contextCompactionDisplayStatus(running, messageStatus), 'interrupted');
  for (const status of ['completed', 'failed', 'cancelled', 'interrupted'] as const)
    assert.equal(contextCompactionDisplayStatus(compaction({ status }), 'interrupted'), status);
  assert.equal(running.status, 'running');
});

test('恢复元数据帧不重复结束或追加思考，刷新保留相同内容与归属', { timeout }, async () => {
  const initial = snapshot();
  initial.messages.items[0]!.parts[0]!.attemptId = 'failed-attempt';
  const view = new ConversationView(initial);
  try {
    await view.initialize();
    const parts = structuredClone(initial.messages.items[0]!.parts);
    parts[0]!.recoveryExcluded = true;
    assert.equal(await view.apply(frame([], parts)), true);
    const message = view.getMessages()[0]!;
    assert.equal(message.parts[0]!.text, initialParts[0]!.text);
    assert.equal(message.parts[0]!.state, 'complete');
    assert.equal(message.parts[0]!.recoveryExcluded, true);
    assert.equal(message.parts.length, 2);
    const reloaded = new ConversationView({
      ...initial,
      sequence: 9,
      messages: { ...initial.messages, items: [message] },
    });
    try {
      await reloaded.initialize();
      assert.deepEqual(reloaded.getMessages()[0]!.parts, message.parts);
    } finally {
      reloaded.close();
    }
  } finally {
    view.close();
  }
});
async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('projection did not settle');
}

test('SDK 重建快照后接续混合分块，身份和取消状态来自后台，正文不含推理', { timeout }, async () => {
  const authoritative = snapshot();
  const original = structuredClone(authoritative);
  const view = new ConversationView(authoritative);
  try {
    await view.initialize();
    const parts: ChatMessagePart[] = [
      initialParts[0],
      { ...initialParts[1], state: 'complete', endedAt: 300 },
      part('stable:reasoning:31', 'reasoning', 2, '', 'cancelled'),
    ];
    assert.equal(
      await view.apply(
        frame(
          [
            { type: 'text-delta', id: 'stable:text:19', delta: '，后半段。' },
            { type: 'text-end', id: 'stable:text:19' },
            { type: 'reasoning-start', id: 'stable:reasoning:31' },
            { type: 'reasoning-delta', id: 'stable:reasoning:31', delta: '另一段公开思考' },
            { type: 'reasoning-end', id: 'stable:reasoning:31' },
            { type: 'abort', reason: 'cancelled' },
          ],
          parts,
          { status: 'interrupted' },
        ),
      ),
      true,
    );
    const message = view.getMessages()[0];
    assert.deepEqual(
      message.parts.map((content) => content.partId),
      ['stable:reasoning:7', 'stable:text:19', 'stable:reasoning:31'],
    );
    assert.deepEqual(
      message.parts.map((content) => content.kind),
      ['reasoning', 'text', 'reasoning'],
    );
    assert.equal(message.parts[2].state, 'cancelled');
    assert.equal(message.parts[2].text, '另一段公开思考');
    assert.equal(message.status, 'interrupted');
    assert.equal(message.content, '前半段，后半段。');
    assert.equal(message.preview, message.content);
    assert.ok(!JSON.stringify(message).includes('limeaBarrier'));
    assert.deepEqual(authoritative, original);
  } finally {
    view.close();
  }
});

test('重复已包含帧在 SDK 之前忽略，断档和实例变化停止拼接', { timeout }, async () => {
  const view = new ConversationView(snapshot());
  try {
    await view.initialize();
    const update = frame([{ type: 'text-delta', id: 'stable:text:19', delta: '新增' }]);
    assert.equal(await view.apply(update), true);
    assert.equal(await view.apply(update), false);
    assert.equal(await view.apply({ ...update, fromSequence: 6, toSequence: 8 }), false);
    assert.equal(view.getMessages()[0].content, '前半段新增');
    await assert.rejects(
      view.apply({ ...update, fromSequence: 10, toSequence: 11 }),
      /sequence-gap/,
    );
    await assert.rejects(view.apply({ ...update, epoch: 'backend:two' }), /sequence-gap/);
    assert.equal(view.getMessages()[0].content, '前半段新增');
    assert.equal(await view.apply({ ...update, subscriptionId: 'obsolete' }), false);
    assert.equal(await view.apply({ ...update, sessionId: 'different-session' }), false);
  } finally {
    view.close();
  }
});

test('未知分块、缺失开始、身份变更和私有元数据不能越过公开内容适配', { timeout }, async () => {
  for (const invalid of [
    frame([{ type: 'text-delta', id: 'missing-start', delta: '不能拼接' }]),
    frame([{ type: 'reasoning-delta', id: 'stable:text:19', delta: '不能改类型' }]),
    frame([
      {
        type: 'reasoning-start',
        id: 'new-part',
        // fixture 故意用扁平私有元数据触发适配层拒绝；ProviderMetadata 契约是双层 JSON 对象，类型上经 unknown 放行。
        providerMetadata: { signature: 'private' } as unknown as ProviderMetadata,
      },
    ]),
    frame([{ type: 'data-private-signature', data: 'private' }]),
    frame([{ type: 'message-metadata', messageMetadata: { encryptedReasoning: 'private' } }]),
    frame([{ type: 'tool-input-start', toolCallId: 'tool', toolName: 'shell' }]),
    frame([], [initialParts[0], { ...initialParts[1], partId: 'replaced-id' }]),
    frame([], initialParts, { runId: 'different-run' }),
  ]) {
    const view = new ConversationView(snapshot());
    try {
      await view.initialize();
      await assert.rejects(view.apply(invalid));
      assert.deepEqual(view.getMessages()[0].parts, initialParts);
    } finally {
      view.close();
    }
  }
});

test('预算截断和失败保持独立终态，不把 SDK done 当成成功', { timeout }, async () => {
  for (const state of ['truncated', 'failed', 'interrupted'] as const) {
    const view = new ConversationView(snapshot());
    try {
      await view.initialize();
      const parts: ChatMessagePart[] = [
        initialParts[0],
        { ...initialParts[1], state, endedAt: 900 },
      ];
      await view.apply(
        frame([{ type: 'text-end', id: 'stable:text:19' }], parts, {
          status: 'interrupted',
          errorCode: state === 'truncated' ? 'model-output-too-large' : 'model-request-failed',
        }),
      );
      assert.equal(view.getMessages()[0].parts[1].state, state);
      assert.equal(view.getMessages()[0].status, 'interrupted');
      assert.equal(view.getMessages()[0].content, '前半段');
    } finally {
      view.close();
    }
  }
});

test('相同类型的新正文块也必须按后台身份顺序开始，不能静默互换内容', { timeout }, async () => {
  const view = new ConversationView(snapshot());
  try {
    await view.initialize();
    const parts: ChatMessagePart[] = [
      initialParts[0],
      { ...initialParts[1], state: 'complete', endedAt: 300 },
      part('stable:text:A', 'text', 2, ''),
      part('stable:text:B', 'text', 3, ''),
    ];
    await assert.rejects(
      view.apply(
        frame(
          [
            { type: 'text-end', id: 'stable:text:19' },
            { type: 'text-start', id: 'stable:text:B' },
            { type: 'text-delta', id: 'stable:text:B', delta: 'B 的内容' },
            { type: 'text-start', id: 'stable:text:A' },
            { type: 'text-delta', id: 'stable:text:A', delta: 'A 的内容' },
          ],
          parts,
        ),
      ),
      /invalid-stream/,
    );
    assert.deepEqual(view.getMessages()[0].parts, initialParts);
  } finally {
    view.close();
  }
});

test('快照请求未回时暂存增量，整体替换后丢掉已覆盖帧并接续尾部', { timeout }, async () => {
  const loaded = deferred();
  const changes: ChatMessage[][] = [];
  const invalid: string[] = [];
  const subscription = new ConversationViewSubscription('session', 'subscription', {
    onSnapshot: (_snapshot, messages) => changes.push(messages),
    onChange: (messages) => changes.push(messages),
    onInvalidate: (code) => invalid.push(code),
  });
  const load = subscription.load(loaded.promise);
  const update = frame([{ type: 'text-delta', id: 'stable:text:19', delta: '接续' }]);
  subscription.receive({ ...update, fromSequence: 6, toSequence: 8 });
  subscription.receive(update);
  assert.equal(changes.length, 0);
  loaded.resolve(snapshot());
  await load;
  await waitFor(() => changes.length === 2);
  assert.equal(changes[0][0].content, '前半段');
  assert.equal(changes[1][0].content, '前半段接续');
  assert.deepEqual(invalid, []);
  subscription.close();
});

test('关闭旧订阅隔离迟到快照与帧，不取消或重放后台运行', { timeout }, async () => {
  const pending = deferred();
  const changes: ChatMessage[][] = [];
  const invalid: string[] = [];
  const subscription = new ConversationViewSubscription('session', 'subscription', {
    onSnapshot: (_snapshot, messages) => changes.push(messages),
    onChange: (messages) => changes.push(messages),
    onInvalidate: (code) => invalid.push(code),
  });
  const load = subscription.load(pending.promise);
  subscription.close();
  subscription.receive(frame([{ type: 'text-delta', id: 'stable:text:19', delta: '迟到' }]));
  pending.resolve(snapshot());
  await load;
  assert.deepEqual(changes, []);
  assert.deepEqual(invalid, []);
});

test(
  '重载快照保留结束状态未确认的错误事实，不能以无活跃运行推断保存成功',
  { timeout },
  async () => {
    const initial = snapshot();
    initial.errorCode = 'conversation-storage-failed';
    initial.activeRun = null;
    initial.messages.items[0].status = 'interrupted';
    initial.messages.items[0].parts[1].state = 'failed';
    initial.messages.items[0].parts[1].endedAt = 900;
    const callbacks: {
      errorCode?: string;
      activeRun: ChatConversationSnapshot['activeRun'];
      messages: ChatMessage[];
    }[] = [];
    const subscription = new ConversationViewSubscription('session', 'subscription', {
      onSnapshot: (loaded, messages) =>
        callbacks.push({
          errorCode: loaded.errorCode,
          activeRun: loaded.activeRun,
          messages,
        }),
      onChange: () => assert.fail('unexpected delta'),
      onInvalidate: () => assert.fail('invalidated'),
    });
    await subscription.load(Promise.resolve(initial));
    assert.equal(callbacks.length, 1);
    assert.equal(callbacks[0].errorCode, 'conversation-storage-failed');
    assert.equal(callbacks[0].activeRun, null);
    assert.equal(callbacks[0].messages[0].status, 'interrupted');
    assert.equal(callbacks[0].messages[0].parts[1].state, 'failed');
    subscription.close();
  },
);

test('断档和读取器错误使订阅只失效一次，后续帧不继续归并', { timeout }, async () => {
  for (const invalidFrame of [
    frame([{ type: 'text-delta', id: 'stable:text:19', delta: '断档' }], initialParts, {
      fromSequence: 9,
      toSequence: 10,
    }),
    frame([{ type: 'reasoning-delta', id: 'missing', delta: '缺开始' }]),
  ]) {
    const changes: ChatMessage[][] = [];
    const invalid: string[] = [];
    const subscription = new ConversationViewSubscription('session', 'subscription', {
      onSnapshot: (_snapshot, messages) => changes.push(messages),
      onChange: (messages) => changes.push(messages),
      onInvalidate: (code) => invalid.push(code),
    });
    await subscription.load(Promise.resolve(snapshot()));
    subscription.receive(invalidFrame);
    await waitFor(() => invalid.length === 1);
    subscription.receive(frame([{ type: 'text-delta', id: 'stable:text:19', delta: '不能继续' }]));
    assert.equal(changes.length, 1);
    assert.deepEqual(invalid, ['conversation-stream-resync']);
    subscription.close();
  }
});

test('订阅帧数量和字节超限均停止缓冲，迟到快照不能复活订阅', { timeout }, async () => {
  for (const mode of ['count', 'bytes']) {
    const pending = deferred();
    const invalid: string[] = [];
    let changed = 0;
    const subscription = new ConversationViewSubscription('session', 'subscription', {
      onSnapshot: () => {
        changed++;
      },
      onChange: () => {
        changed++;
      },
      onInvalidate: (code) => invalid.push(code),
    });
    const load = subscription.load(pending.promise);
    const update = frame([
      {
        type: 'text-delta',
        id: 'stable:text:19',
        delta: mode === 'bytes' ? 'x'.repeat(CONVERSATION_FRAME_BUFFER_BYTES) : 'x',
      },
    ]);
    for (
      let index = 0;
      index < (mode === 'bytes' ? 1 : CONVERSATION_FRAME_BUFFER_LIMIT + 1);
      index++
    )
      subscription.receive(update);
    assert.deepEqual(invalid, ['buffer-overflow']);
    pending.resolve(snapshot());
    await load;
    assert.equal(changed, 0);
    subscription.close();
  }
});

test('历史分页只添加未知消息，不覆盖当前活跃消息与后续增量', { timeout }, async () => {
  const changes: ChatMessage[][] = [];
  const subscription = new ConversationViewSubscription('session', 'subscription', {
    onSnapshot: (_snapshot, messages) => changes.push(messages),
    onChange: (messages) => changes.push(messages),
    onInvalidate: () => assert.fail('invalidated'),
  });
  await subscription.load(Promise.resolve(snapshot()));
  const older: ChatMessage = {
    ...snapshot().messages.items[0],
    messageId: 'older',
    status: 'complete',
    parts: [part('older:text', 'text', 0, '更早正文', 'complete')],
  };
  const paged = subscription.prepend([older, snapshot().messages.items[0]]);
  assert.deepEqual(
    paged.map((message) => message.messageId),
    ['older', 'message'],
  );
  subscription.receive(frame([{ type: 'text-delta', id: 'stable:text:19', delta: '新内容' }]));
  await waitFor(() => changes.length === 2);
  assert.equal(changes[1][1].content, '前半段新内容');
  assert.equal(changes[1][0].messageId, 'older');
  subscription.close();
});

test('流式摘要取最新非空行且有界，保留中文文本', () => {
  assert.equal(reasoningSummary('第一行\n\n  最新的思考内容。  \n\n'), '最新的思考内容。');
  assert.equal(reasoningSummary('\n  \n'), '');
  assert.equal(reasoningSummary('很'.repeat(1_000)).length, 160);
});

test('生成中、单步结束及中断正文不展示消息操作', () => {
  const message: ChatMessage = {
    ...snapshot().messages.items[0],
    parts: [part('final', 'text', 0, '尚未确认的答复', 'complete')],
  };
  for (const status of ['partial', 'interrupted'] as const)
    assert.equal(completedMessageActions({ ...message, status }), null);
  for (const state of ['streaming', 'cancelled', 'failed', 'truncated', 'interrupted'] as const)
    assert.equal(
      completedMessageActions({
        ...message,
        status: 'complete',
        parts: [part('final', 'text', 0, '未正常结束的正文', state)],
      }),
      null,
    );
  assert.equal(
    completedMessageActions({
      ...message,
      status: 'complete',
      parts: [{ ...message.parts[0], endedAt: null }],
    }),
    null,
  );
});

test('复制只取最后正文，时间固定为正文结束时刻，后续快照更新不改变', () => {
  const final = '  ## 最后答复\n\n读取完成😀\n';
  const message: ChatMessage = {
    ...snapshot().messages.items[0],
    status: 'complete',
    content: '先检查文件。' + final,
    updatedAt: 9_000,
    parts: [
      part('reasoning', 'reasoning', 0, '思考内容', 'complete'),
      part('preamble', 'text', 1, '先检查文件。', 'complete'),
      part('read', 'tool', 2, '', 'complete'),
      { ...part('final', 'text', 3, final, 'complete'), endedAt: 6_000 },
      part('empty', 'text', 4, '', 'complete'),
    ],
  };
  const expected = { content: final, completedAt: 6_000 };
  assert.deepEqual(completedMessageActions(message), expected);
  assert.deepEqual(
    completedMessageActions({ ...structuredClone(message), updatedAt: 15_000, revision: 99 }),
    expected,
  );
  for (const tail of [
    part('later-tool', 'tool', 5, '', 'complete'),
    part('later-reasoning', 'reasoning', 5, '继续思考', 'complete'),
    part('truncated', 'text', 5, '', 'truncated'),
  ])
    assert.equal(completedMessageActions({ ...message, parts: [...message.parts, tail] }), null);
});

test('用户消息发送完成即可复制全文，时间保持发送时刻', () => {
  const message: ChatMessage = {
    ...snapshot().messages.items[0],
    role: 'user',
    status: 'complete',
    content: '用户提交的完整正文',
    createdAt: 100,
    updatedAt: 900,
  };
  assert.deepEqual(completedMessageActions(message), {
    content: message.content,
    completedAt: 100,
  });
  assert.equal(completedMessageActions({ ...message, status: 'partial' }), null);
  assert.equal(completedMessageActions({ ...message, content: '  ' }), null);
});

test('手动推理展开偏好有界保留，流式更新不改动选择，最近操作不会被提前淘汰', () => {
  const preferences = new Map<string, boolean>();
  setReasoningPreference(preferences, 'first', true);
  for (let index = 0; index < REASONING_PREFERENCE_LIMIT - 1; index++)
    setReasoningPreference(preferences, `part:${index}`, false);
  assert.equal(preferences.size, REASONING_PREFERENCE_LIMIT);
  setReasoningPreference(preferences, 'first', false);
  setReasoningPreference(preferences, 'newest', true);
  assert.equal(preferences.size, REASONING_PREFERENCE_LIMIT);
  assert.equal(preferences.get('first'), false);
  assert.equal(preferences.get('newest'), true);
  assert.equal(preferences.has('part:0'), false);
});

const navigationMessage = (
  messageId: string,
  role: ChatMessage['role'],
  content: string,
  parts: ChatMessagePart[] = [],
  status: ChatMessageStatus = 'complete',
): ChatMessage => ({
  ...snapshot().messages.items[0],
  messageId,
  role,
  content,
  parts,
  status,
});

test('轮次摘要只显示最终正文，工具阶段和思考不伪装成回复', () => {
  const user = navigationMessage('user', 'user', '请读取文件');
  const progress = part('progress', 'text', 0, '我先读文件', 'complete');
  const tool = part('read', 'tool', 1, '秘密参数', 'complete');
  const reasoning = part('thinking', 'reasoning', 2, '秘密思考', 'complete');
  const assistant = navigationMessage(
    'assistant',
    'assistant',
    '我先读文件',
    [progress, tool, reasoning],
    'partial',
  );
  const working = conversationTurns([user, assistant]);
  assert.equal(working[0].assistantPreview, '');
  assert.equal(working[0].isRunning, true);
  const complete = conversationTurns([
    user,
    {
      ...assistant,
      status: 'complete',
      parts: [...assistant.parts, part('answer', 'text', 3, '这是最终正文', 'complete')],
    },
  ]);
  assert.equal(complete[0].assistantPreview, '这是最终正文');
  assert.equal(complete[0].isRunning, false);
  assert.ok(!JSON.stringify(complete).includes('秘密'));
});

test('历史前插保持提问身份，孤立助手消息不归入后续轮次', () => {
  const first = navigationMessage('first', 'user', '第一问');
  const second = navigationMessage('second', 'user', '第二问');
  const messages = [
    first,
    navigationMessage('reply', 'assistant', '正文', [
      part('answer', 'text', 0, '正文', 'complete'),
    ]),
    second,
  ];
  const initial = conversationTurns(messages);
  const older = navigationMessage('older', 'user', '更早一问');
  const orphan = navigationMessage('orphan', 'assistant', '不能串入下一轮', [
    part('orphan-text', 'text', 0, '不能串入下一轮', 'complete'),
  ]);
  const prepended = conversationTurns([older, ...messages]);
  assert.deepEqual(
    prepended.slice(1).map((turn) => turn.messageId),
    initial.map((turn) => turn.messageId),
  );
  assert.deepEqual(
    prepended.slice(1).map((turn) => turn.messageIndex),
    [1, 3],
  );
  const orphanPage = conversationTurns([orphan, second]);
  assert.equal(orphanPage.length, 1);
  assert.equal(orphanPage[0].assistantPreview, '');
  assert.deepEqual(conversationTurns([orphan]), []);
});

test('当前刻度按真实可见行定位，长回复、边界和前插后的索引均正确', () => {
  // 刻度定位只消费 messageId 与 messageIndex，其余 ConversationTurn 字段不参与该函数契约。
  const turns = [
    { messageId: 'first', messageIndex: 0 },
    { messageId: 'second', messageIndex: 2 },
  ] as ConversationTurn[];
  const rows = [
    { index: 0, start: 0, size: 80 },
    { index: 1, start: 80, size: 1400 },
    { index: 2, start: 1480, size: 80 },
    { index: 3, start: 1560, size: 200 },
  ];
  assert.equal(activeConversationTurn(turns, rows, 900), 'first');
  assert.equal(activeConversationTurn(turns, rows, 1480), 'second');
  assert.equal(activeConversationTurn(turns, rows.slice(2), 1500), 'second');
  assert.equal(activeConversationTurn([], rows, 100), null);
  assert.equal(activeConversationTurn(turns, [], 100), null);
  assert.equal(
    activeConversationTurn(
      [{ messageId: 'later', messageIndex: 1 }] as ConversationTurn[],
      rows,
      0,
    ),
    null,
  );
});

test('预览归一空白、限制两段和总长度，保留原文字符而不执行标记', () => {
  assert.equal(
    turnPreview(' \n第一段  内容\n续行\n\n第二段\n\n第三段'),
    '第一段 内容 续行\n第二段',
  );
  const long = turnPreview('长'.repeat(1000));
  assert.equal(long.length, TURN_PREVIEW_CHAR_LIMIT);
  assert.ok(long.endsWith('…'));
  assert.ok(turnPreview('😀'.repeat(220)).isWellFormed());
  assert.equal(
    turnPreview('<script>window.unsafe=true</script>'),
    '<script>window.unsafe=true</script>',
  );
  assert.equal(turnPreview(' \n\n '), '');
});

test('历史快照中的 Skill summary 可以重建并保留工具块', { timeout }, async () => {
  const authoritative = snapshot();
  const message = authoritative.messages.items[0]!;
  const skillPart: ChatMessagePart = {
    partId: 'skill-part',
    kind: 'tool',
    ordinal: 0,
    text: '',
    state: 'complete',
    startedAt: 100,
    endedAt: 200,
    tool: {
      executionId: 'skill-execution',
      stepId: 'step',
      callId: 'skill-call',
      name: 'Skill',
      status: 'succeeded',
      inputText: '{"name":"skill-creator"}',
      input: { name: 'skill-creator' },
      result: {
        type: 'skill',
        name: 'skill-creator',
        truncated: true,
        reference: 'guide.md',
        referenceCount: 1,
        scriptCount: 0,
        assetCount: 0,
      },
      startedAt: 100,
      finishedAt: 200,
    },
  };
  authoritative.messages.items[0] = {
    ...message,
    status: 'complete',
    content: '',
    contentLength: 0,
    parts: [skillPart],
  };
  const view = new ConversationView(authoritative);
  try {
    await view.initialize();
    const parts = view.getMessages()[0]!.parts;
    assert.equal(parts.length, 1);
    assert.equal(parts[0]!.kind, 'tool');
    assert.equal(parts[0]!.tool?.name, 'Skill');
  } finally {
    view.close();
  }
});

test('插件结果同时支持持久历史重建与实时工具结果投影', { timeout }, async () => {
  const toolPart: ChatMessagePart = {
    partId: 'plugin-part',
    kind: 'tool',
    ordinal: 0,
    text: '{}',
    state: 'complete',
    startedAt: 100,
    endedAt: 200,
    tool: {
      executionId: 'execution',
      stepId: 'step',
      callId: 'call',
      name: 'plugin_0123456789abcdef_start',
      status: 'succeeded',
      inputText: '{}',
      input: {},
      startedAt: 100,
      finishedAt: 200,
      result: {
        type: 'plugin',
        pluginId: 'fixture.game',
        toolId: 'start',
        title: '游戏',
        data: { score: 1 },
      },
    },
  };
  for (const live of [false, true]) {
    const authoritative = snapshot();
    authoritative.messages.items[0] = {
      ...authoritative.messages.items[0]!,
      content: '',
      contentLength: 0,
      parts: live ? [] : [toolPart],
    };
    const view = new ConversationView(authoritative);
    try {
      await view.initialize();
      if (live)
        await view.apply(
          frame(
            [
              {
                type: 'tool-input-start',
                toolCallId: 'plugin-part',
                toolName: toolPart.tool!.name,
                dynamic: true,
              },
              { type: 'tool-input-delta', toolCallId: 'plugin-part', inputTextDelta: '{}' },
              {
                type: 'tool-input-available',
                toolCallId: 'plugin-part',
                toolName: toolPart.tool!.name,
                input: {},
                dynamic: true,
              },
              {
                type: 'tool-output-available',
                toolCallId: 'plugin-part',
                output: toolPart.tool!.result,
                dynamic: true,
              },
            ],
            [toolPart],
          ),
        );
      assert.deepEqual(view.getMessages()[0]!.parts[0]!.tool?.result, toolPart.tool!.result);
    } finally {
      view.close();
    }
  }
});
