import assert from 'node:assert/strict';
import test from 'node:test';
import type { UIMessage, UIMessageChunk } from 'ai';
import { readUIMessageStream } from 'ai';

// 验证依赖契约，不模拟尚未实现的 LimeA 投影。
// 后台明确提供标识，解析器更换后仍使用同一标识接续。
const messageId = 'background:assistant:42';
const firstTextId = 'background:text:11';
const secondTextId = 'background:text:27';
const reasoningId = 'background:reasoning:19';
const timeout = 5_000;

// 测试观察的是 SDK 对外暴露的快照形状：标识、文本、状态和工具调用字段。
// 用例还会故意投放拼接出来的非法分块，因此分块本身保持宽类型。
type SnapshotPart = {
  type: string;
  id?: string;
  text?: string;
  state?: string;
  data?: { toolCallId?: string; state?: string };
  toolCallId?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

type Snapshot = {
  id: string;
  role: 'assistant';
  parts: SnapshotPart[];
};

function chunksStream(chunks: readonly unknown[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(structuredClone(chunk) as UIMessageChunk);
      controller.close();
    },
  });
}

async function read(chunks: readonly unknown[], message?: Snapshot): Promise<Snapshot[]> {
  return (await Array.fromAsync(
    readUIMessageStream({
      stream: chunksStream(chunks),
      ...(message ? { message: structuredClone(message) as unknown as UIMessage } : {}),
      terminateOnError: true,
    }),
  )) as unknown as Snapshot[];
}

function contents(message: Snapshot) {
  return message.parts.map(({ type, id, text, state }) => ({ type, id, text, state }));
}

// 每个分块序列至少产出一帧快照；取末帧时先确认存在，再继续观察末帧内容。
function last(snapshots: Snapshot[]): Snapshot {
  const snapshot = snapshots.at(-1);
  assert.ok(snapshot);
  return snapshot;
}

const prefix = [
  { type: 'start', messageId },
  { type: 'reasoning-start', id: reasoningId },
  { type: 'reasoning-delta', id: reasoningId, delta: '检查来源。' },
  { type: 'reasoning-end', id: reasoningId },
  { type: 'text-start', id: firstTextId },
  { type: 'text-delta', id: firstTextId, delta: '第一段正文。' },
  { type: 'text-end', id: firstTextId },
  { type: 'text-start', id: secondTextId },
  { type: 'text-delta', id: secondTextId, delta: '第二段' },
];

const suffix = [
  { type: 'text-delta', id: secondTextId, delta: '正文。' },
  { type: 'text-end', id: secondTextId },
  { type: 'reasoning-start', id: 'background:reasoning:31' },
  { type: 'reasoning-delta', id: 'background:reasoning:31', delta: '继续核实。' },
  { type: 'reasoning-end', id: 'background:reasoning:31' },
  { type: 'text-start', id: 'background:text:38' },
  { type: 'text-delta', id: 'background:text:38', delta: '最终结论。' },
  { type: 'text-end', id: 'background:text:38' },
  { type: 'finish', finishReason: 'stop' },
];

test('SDK 接受后台显式分块标识，但仅推理输出保留标识', { timeout }, async () => {
  const snapshots = await read([
    { type: 'start', messageId },
    { type: 'text-start', id: firstTextId },
    { type: 'reasoning-start', id: reasoningId },
    { type: 'text-start', id: secondTextId },
    { type: 'text-delta', id: secondTextId, delta: '第二段' },
    { type: 'reasoning-delta', id: reasoningId, delta: '推理' },
    { type: 'text-delta', id: firstTextId, delta: '第一段' },
    { type: 'text-delta', id: secondTextId, delta: '续接' },
    { type: 'text-end', id: firstTextId },
    { type: 'reasoning-end', id: reasoningId },
    { type: 'text-end', id: secondTextId },
    { type: 'finish', finishReason: 'stop' },
  ]);

  assert.equal(last(snapshots).id, messageId);
  assert.deepEqual(contents(last(snapshots)), [
    { type: 'text', id: undefined, text: '第一段', state: 'done' },
    { type: 'reasoning', id: reasoningId, text: '推理', state: 'done' },
    { type: 'text', id: undefined, text: '第二段续接', state: 'done' },
  ]);
  // 正文身份必须独立保存，不能从 SDK 输出数组下标反推。
  assert.ok(
    last(snapshots)
      .parts.filter((part) => part.type === 'text')
      .every((part) => !('id' in part)),
  );
  assert.equal(snapshots[1].parts[0].text, '');
  assert.equal(snapshots[1].parts[0].state, 'streaming');
});

test('空解析器重建完整块和活跃正文快照后续接，内容与不中断运行完全一致', { timeout }, async () => {
  const beforeReconnect = last(await read(prefix));
  const uninterrupted = last(await read([...prefix, ...suffix]));
  // 标识来自后台记录，不从 SDK 正文快照生成。
  // 已保存文本重建为一个有界增量，不重放逐字符历史。
  const rebuild = [
    { type: 'start', messageId: beforeReconnect.id },
    { type: 'reasoning-start', id: reasoningId },
    { type: 'reasoning-delta', id: reasoningId, delta: beforeReconnect.parts[0].text },
    { type: 'reasoning-end', id: reasoningId },
    { type: 'text-start', id: firstTextId },
    { type: 'text-delta', id: firstTextId, delta: beforeReconnect.parts[1].text },
    { type: 'text-end', id: firstTextId },
    { type: 'text-start', id: secondTextId },
    { type: 'text-delta', id: secondTextId, delta: beforeReconnect.parts[2].text },
  ];

  const snapshots = await read([...rebuild, ...suffix]);
  const resumed = last(snapshots);
  assert.deepEqual(resumed, uninterrupted);
  assert.equal(resumed.parts.length, 5);
  assert.deepEqual(
    resumed.parts.map((part) => part.type),
    ['reasoning', 'text', 'text', 'reasoning', 'text'],
  );
  assert.equal(beforeReconnect.parts[2].text, '第二段');
  assert.equal(beforeReconnect.parts[2].state, 'streaming');
  assert.equal(snapshots[rebuild.length - 1].parts[2].text, '第二段');
  assert.equal(snapshots[rebuild.length - 1].parts[2].state, 'streaming');
});

test('不同解析器从活跃推理快照重建后续接原标识，不生成重复推理块', { timeout }, async () => {
  const initial = [
    { type: 'start', messageId },
    { type: 'text-start', id: firstTextId },
    { type: 'text-delta', id: firstTextId, delta: '正文已保存。' },
    { type: 'text-end', id: firstTextId },
    { type: 'reasoning-start', id: reasoningId },
    { type: 'reasoning-delta', id: reasoningId, delta: '推理前半段' },
  ];
  const snapshot = last(await read(initial));
  const remaining = [
    { type: 'reasoning-delta', id: reasoningId, delta: '，后半段。' },
    { type: 'reasoning-end', id: reasoningId },
    { type: 'finish', finishReason: 'stop' },
  ];
  const rebuild = [
    { type: 'start', messageId: snapshot.id },
    { type: 'text-start', id: firstTextId },
    { type: 'text-delta', id: firstTextId, delta: snapshot.parts[0].text },
    { type: 'text-end', id: firstTextId },
    { type: 'reasoning-start', id: reasoningId },
    { type: 'reasoning-delta', id: reasoningId, delta: snapshot.parts[1].text },
  ];

  const resumed = last(await read([...rebuild, ...remaining]));
  assert.deepEqual(resumed, last(await read([...initial, ...remaining])));
  assert.deepEqual(contents(resumed), [
    { type: 'text', id: undefined, text: '正文已保存。', state: 'done' },
    { type: 'reasoning', id: reasoningId, text: '推理前半段，后半段。', state: 'done' },
  ]);
  assert.equal(snapshot.parts[1].text, '推理前半段');
});

test('直接传消息快照不能恢复正文与推理的活跃映射，裸增量明确失败', { timeout }, async () => {
  const snapshot = last(await read(prefix));
  await assert.rejects(
    read([{ type: 'text-delta', id: secondTextId, delta: '续接' }], snapshot),
    /missing text part/,
  );

  const reasoningSnapshot = last(
    await read([
      { type: 'start', messageId },
      { type: 'reasoning-start', id: reasoningId },
      { type: 'reasoning-delta', id: reasoningId, delta: '原推理' },
    ]),
  );
  await assert.rejects(
    read([{ type: 'reasoning-delta', id: reasoningId, delta: '续接' }], reasoningSnapshot),
    /missing reasoning part/,
  );
});

test('重复和乱序正文、推理增量按接收顺序追加，SDK 不承担去重和序号校验', { timeout }, async () => {
  for (const type of ['text', 'reasoning']) {
    const id = `background:${type}:repeat`;
    const repeated = { type: `${type}-delta`, id, delta: '后段' };
    const final = last(
      await read([
        { type: 'start', messageId },
        { type: `${type}-start`, id },
        repeated,
        repeated,
        { type: `${type}-delta`, id, delta: '前段' },
        { type: `${type}-end`, id },
      ]),
    );
    assert.equal(final.parts.length, 1);
    assert.equal(final.parts[0].text, '后段后段前段');
  }
});

test('缺少开始、结束先到和结束后增量会报错，重复开始会新增分块', { timeout }, async () => {
  for (const type of ['text', 'reasoning']) {
    const id = `background:${type}:invalid`;
    for (const chunks of [
      [{ type: `${type}-delta`, id, delta: '没有开始' }],
      [{ type: `${type}-end`, id }],
      [
        { type: `${type}-start`, id },
        { type: `${type}-end`, id },
        { type: `${type}-delta`, id, delta: '迟到' },
      ],
    ]) {
      await assert.rejects(read(chunks), /missing (?:text|reasoning) part/);
    }
    const final = last(
      await read([
        { type: `${type}-start`, id },
        { type: `${type}-delta`, id, delta: '旧块' },
        { type: `${type}-start`, id },
        { type: `${type}-delta`, id, delta: '新块' },
        { type: `${type}-end`, id },
      ]),
    );
    assert.equal(final.parts.length, 2);
    assert.equal(final.parts[0].text, '旧块');
    assert.equal(final.parts[0].state, 'streaming');
    assert.equal(final.parts[1].text, '新块');
    assert.equal(final.parts[1].state, 'done');
  }
});

test('工具调用按显式标识更新同一分块，SDK 实际支持七种参数审批结果状态', { timeout }, async () => {
  const toolCallId = 'background:tool:9';
  const snapshots = await read([
    { type: 'start', messageId },
    { type: 'tool-input-start', toolCallId, toolName: 'read' },
    { type: 'tool-input-delta', toolCallId, inputTextDelta: '{"path":"example.txt"}' },
    { type: 'tool-input-available', toolCallId, toolName: 'read', input: { path: 'example.txt' } },
    { type: 'tool-approval-request', toolCallId, approvalId: 'background:approval:9' },
    { type: 'tool-approval-response', approvalId: 'background:approval:9', approved: true },
    { type: 'tool-output-available', toolCallId, output: { text: '已保存结果' } },
    { type: 'tool-input-available', toolCallId: 'background:tool:10', toolName: 'read', input: {} },
    {
      type: 'tool-approval-request',
      toolCallId: 'background:tool:10',
      approvalId: 'background:approval:10',
    },
    { type: 'tool-approval-response', approvalId: 'background:approval:10', approved: false },
    { type: 'tool-output-denied', toolCallId: 'background:tool:10' },
    { type: 'tool-input-available', toolCallId: 'background:tool:11', toolName: 'read', input: {} },
    { type: 'tool-output-error', toolCallId: 'background:tool:11', errorText: '受控失败' },
    { type: 'finish', finishReason: 'stop' },
  ]);

  const states = new Set();
  for (const snapshot of snapshots) {
    const calls = snapshot.parts.filter((part) => part.type === 'tool-read');
    assert.equal(new Set(calls.map((part) => part.toolCallId)).size, calls.length);
    for (const part of calls) states.add(part.state);
  }
  assert.deepEqual([...states].sort(), [
    'approval-requested',
    'approval-responded',
    'input-available',
    'input-streaming',
    'output-available',
    'output-denied',
    'output-error',
  ]);
  const final = last(snapshots);
  assert.equal(final.parts.length, 3);
  assert.equal(final.parts[0].toolCallId, toolCallId);
  assert.deepEqual(final.parts[0].input, { path: 'example.txt' });
  assert.deepEqual(final.parts[0].output, { text: '已保存结果' });
  assert.equal(final.parts[1].state, 'output-denied');
  assert.equal(final.parts[2].errorText, '受控失败');
  await assert.rejects(
    read([{ type: 'tool-output-available', toolCallId: 'missing-call', output: {} }]),
    /No tool invocation/,
  );
});

test(
  '同类型同标识数据块原位替换，工具执行扩展可保持位置但仍需项目校验和合成',
  { timeout },
  async () => {
    const executionId = 'background:execution:9';
    const snapshots = await read([
      { type: 'start', messageId },
      {
        type: 'data-tool-execution',
        id: executionId,
        data: { toolCallId: 'background:tool:9', state: 'queued' },
      },
      { type: 'text-start', id: firstTextId },
      { type: 'text-delta', id: firstTextId, delta: '后续正文' },
      { type: 'text-end', id: firstTextId },
      {
        type: 'data-tool-execution',
        id: executionId,
        data: { toolCallId: 'background:tool:9', state: 'running' },
      },
      {
        type: 'data-tool-execution',
        id: executionId,
        data: { toolCallId: 'background:tool:9', state: 'unknown' },
      },
      { type: 'data-progress', id: executionId, data: { progress: 50 }, transient: true },
    ]);

    const final = last(snapshots);
    assert.equal(final.parts.length, 2);
    assert.equal(final.parts[0].type, 'data-tool-execution');
    assert.equal(final.parts[0].id, executionId);
    assert.deepEqual(final.parts[0].data, { toolCallId: 'background:tool:9', state: 'unknown' });
    assert.equal(final.parts[1].text, '后续正文');
    assert.equal(snapshots[1].parts[0].data?.state, 'queued');
    assert.ok(!final.parts.some((part) => part.type === 'data-progress'));
  },
);

test('结束消息或流关闭不会替代分块结束，应用终态不能从流耗尽推断', { timeout }, async () => {
  for (const type of ['text', 'reasoning']) {
    const id = `background:${type}:unfinished`;
    const initial = [
      { type: 'start', messageId },
      { type: `${type}-start`, id },
      { type: `${type}-delta`, id, delta: '部分内容' },
    ];
    for (const terminal of [
      [],
      [{ type: 'finish', finishReason: 'stop' }],
      [{ type: 'abort', reason: 'cancelled' }],
    ]) {
      const final = last(await read([...initial, ...terminal]));
      assert.equal(final.parts[0].text, '部分内容');
      assert.equal(final.parts[0].state, 'streaming');
    }
  }
});

test('读取器原地修改传入的助手消息，权威快照必须独立于 SDK 可变副本', { timeout }, async () => {
  const authoritative: Snapshot = {
    id: messageId,
    role: 'assistant',
    parts: [{ type: 'text', text: '已保存正文', state: 'done' }],
  };
  const sdkCopy: Snapshot = structuredClone(authoritative);
  const final = (
    await Array.fromAsync(
      readUIMessageStream({
        message: sdkCopy as unknown as UIMessage,
        stream: chunksStream([
          { type: 'text-start', id: secondTextId },
          { type: 'text-delta', id: secondTextId, delta: '新正文' },
          { type: 'text-end', id: secondTextId },
        ]),
        terminateOnError: true,
      }),
    )
  ).at(-1);

  assert.equal(sdkCopy.parts.length, 2);
  assert.equal(sdkCopy.parts[1].text, '新正文');
  assert.deepEqual(sdkCopy, final);
  assert.notEqual(sdkCopy, final);
  assert.equal(authoritative.parts.length, 1);
  assert.equal(authoritative.parts[0].text, '已保存正文');
});
