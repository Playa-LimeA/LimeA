import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import type { HistoricalRunObservation } from '../../harness/ports/run-coordination.ts';
import type { ChatMessage, ChatMessagePart } from '../../shared/contracts/chat.ts';
import { createHistoryProjector } from './history-projection.ts';

type Store = Parameters<typeof createHistoryProjector>[0]['conversations'];
type ToolRecord = NonNullable<Awaited<ReturnType<Store['getToolExecution']>>>;

const runId = 'past';
let ordinal = 0;
const text = (value: string): ChatMessagePart => ({
  partId: `text-${ordinal}`,
  kind: 'text',
  ordinal: ordinal++,
  text: value,
  state: 'complete',
  startedAt: 1,
  endedAt: 2,
});
const tool = (executionId: string, stepId: string, name = 'Read'): ChatMessagePart => ({
  partId: `tool-${executionId}`,
  kind: 'tool',
  ordinal: ordinal++,
  text: JSON.stringify({ file_path: `${executionId}.md` }),
  state: 'complete',
  startedAt: 1,
  endedAt: 2,
  tool: {
    executionId,
    stepId,
    callId: `call-${executionId}`,
    name: name as never,
    status: 'succeeded',
    inputText: '{}',
    startedAt: null,
    finishedAt: null,
  },
});

function record(
  executionId: string,
  status: string,
  extra: Partial<Record<string, unknown>> = {},
): ToolRecord {
  return {
    executionId,
    runId,
    callId: `call-${executionId}`,
    name: 'Read',
    status,
    input: { file_path: `${executionId}.md` },
    ...(status === 'succeeded'
      ? { result: { type: 'text', content: `${executionId} 内容` } }
      : { errorCode: 'io', errorMessage: '读取失败' }),
    ...extra,
  } as unknown as ToolRecord;
}

async function project(
  parts: ChatMessagePart[],
  records: ToolRecord[],
  observations: HistoricalRunObservation[] = [],
  questions: Record<string, unknown> = {},
): Promise<ModelMessage[]> {
  const byId = new Map(records.map((item) => [item.executionId, item]));
  const projector = createHistoryProjector(
    {
      conversations: {
        getToolExecution: async (id: string) => byId.get(id) ?? null,
        getQuestion: async (id: string) => questions[id] ?? null,
      } as unknown as Store,
      runtimeHistory: async () => observations,
    },
    'current',
  );
  const message = {
    messageId: 'past-out',
    sessionId: 'session',
    runId,
    role: 'assistant',
    status: 'complete',
    sequence: 2,
    content: '',
    parts,
  } as unknown as ChatMessage;
  return (await projector(message)).messages;
}

const shape = (messages: ModelMessage[]) =>
  messages.map((message) =>
    typeof message.content === 'string'
      ? `${message.role}:text`
      : `${message.role}:${message.content.map((part) => part.type).join('+')}`,
  );

test('同一步骤正常结束的多个调用还原为一条助手消息，与轮内续传形态一致', async () => {
  ordinal = 0;
  const messages = await project(
    [text('先读两个文件。'), tool('a', 's1'), text('中间说明'), tool('b', 's1'), text('总结')],
    [record('a', 'succeeded'), record('b', 'failed')],
  );
  assert.deepEqual(shape(messages), [
    'assistant:text+tool-call+text+tool-call',
    'tool:tool-result',
    'tool:tool-result',
    'assistant:text',
  ]);
  const assistant = messages[0]!.content as { type: string; text?: string; toolCallId?: string }[];
  assert.deepEqual(
    assistant.map((part) => part.text ?? part.toolCallId),
    ['先读两个文件。', 'call-a', '中间说明', 'call-b'],
  );
  // 结果顺序与调用一致；失败结果沿用错误引用。
  assert.match(JSON.stringify(messages[1]!.content), /call-a/);
  assert.match(JSON.stringify(messages[2]!.content), /error-text/);
  // 最后一个调用之后的文本仍在结果之后（已知差异）。
  assert.equal(messages[3]!.content, '总结');
});

test('不同步骤的调用各自还原，与现有形态相同', async () => {
  ordinal = 0;
  const messages = await project(
    [text('开始'), tool('a', 's1'), tool('b', 's2')],
    [record('a', 'succeeded'), record('b', 'succeeded')],
  );
  assert.deepEqual(shape(messages), [
    'assistant:text+tool-call',
    'tool:tool-result',
    'assistant:tool-call',
    'tool:tool-result',
  ]);
});

test('组内有未正常结束的工具时整组逐个还原', async () => {
  ordinal = 0;
  const messages = await project(
    [text('开始'), tool('a', 's1'), tool('b', 's1')],
    [record('a', 'succeeded'), record('b', 'unknown')],
  );
  assert.deepEqual(shape(messages).slice(0, 2), ['assistant:text+tool-call', 'tool:tool-result']);
  assert.ok(!shape(messages).includes('assistant:tool-call+tool-call'));
});

test('失败的 Ask 已保存回答时整组逐个还原，观察留在该工具结果之后、下一次调用之前', async () => {
  ordinal = 0;
  const ask = record('ask', 'failed', { name: 'Ask', input: { questions: [] } });
  const messages = await project(
    [text('先问一下'), tool('ask', 's1', 'Ask'), tool('b', 's1')],
    [ask, record('b', 'succeeded')],
    [],
    {
      ask: {
        runId,
        executionId: 'ask',
        status: 'answered',
        questions: [{ id: 'q1', question: '用哪个文件？' }],
        answers: [{ questionId: 'q1', answer: 'b.md' }],
      },
    },
  );
  assert.deepEqual(shape(messages), [
    'assistant:text+tool-call',
    'tool:tool-result',
    'user:text',
    'assistant:tool-call',
    'tool:tool-result',
  ]);
  assert.match(String(messages[2]!.content), /Historical runtime observation/);
});

test('运行时观察插在同一步骤两个调用之间时整组逐个还原', async () => {
  ordinal = 0;
  const parts = [text('开始'), tool('a', 's1'), tool('b', 's1')];
  const messages = await project(
    parts,
    [record('a', 'succeeded'), record('b', 'succeeded')],
    [{ beforePartOrdinal: parts[2]!.ordinal, message: { role: 'user', content: '子代理观察' } }],
  );
  assert.deepEqual(shape(messages), [
    'assistant:text+tool-call',
    'tool:tool-result',
    'user:text',
    'assistant:tool-call',
    'tool:tool-result',
  ]);
});
