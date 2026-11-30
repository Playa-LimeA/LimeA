import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, ChatMessagePart } from '../../../../shared/contracts/chat.ts';
import { SPEECH_MAX_TEXT_CHARS } from '../../../../shared/contracts/speech.ts';
import { collectAutoReads, emptyAutoReaderRecord } from './speech-auto-reader-state.ts';

const textPart = (
  partId: string,
  ordinal: number,
  text: string,
  state: ChatMessagePart['state'] = 'complete',
): ChatMessagePart => ({
  partId,
  kind: 'text',
  ordinal,
  text,
  state,
  startedAt: 1,
  endedAt: state === 'complete' ? 2 : null,
});

const message = (
  messageId: string,
  sequence: number,
  patch: Partial<ChatMessage> = {},
): ChatMessage => ({
  messageId,
  sessionId: 's1',
  runId: `run-${messageId}`,
  sequence,
  role: 'assistant',
  status: 'complete',
  revision: 1,
  preview: '',
  contentLength: 4,
  createdAt: 100,
  updatedAt: 100,
  content: '内容',
  parts: [textPart(`${messageId}-p0`, 0, `正文${messageId}`)],
  ...patch,
});

test('异步加载已有会话：首帧空列表先停止旧音频，快照就绪后跳过已完成内容并继续朗读新分块', () => {
  let state = emptyAutoReaderRecord(10);
  // 首帧进入已有会话，openConversation 仍在加载，messages 为空。
  let step = collectAutoReads(state, {
    sessionId: 's1',
    messages: [],
    loading: true,
    readable: true,
    now: 50,
  });
  state = step.record;
  assert.equal(step.stop, false);
  assert.equal(state.ready, false);
  assert.deepEqual(step.reads, []);

  // 快照返回：包含历史完成消息与一条正在生成的助手消息（第一段已完成，第二段仍在流式输出）。
  const liveParts = [
    textPart('done-before-enter', 0, '进入前已完成', 'complete'),
    textPart('streaming-part', 1, '正在输出', 'streaming'),
  ];
  step = collectAutoReads(state, {
    sessionId: 's1',
    messages: [
      message('old', 1, { createdAt: 20 }),
      message('live', 2, { status: 'partial', createdAt: 30, parts: liveParts }),
    ],
    loading: false,
    readable: true,
    now: 60,
  });
  state = step.record;
  assert.equal(state.ready, true);
  assert.deepEqual(step.reads, [], '历史消息与进入前已完成的分块均不补读');

  // 第二段完成，且新增第三段完成。
  step = collectAutoReads(state, {
    sessionId: 's1',
    messages: [
      message('old', 1, { createdAt: 20 }),
      message('live', 2, {
        status: 'complete',
        createdAt: 30,
        parts: [
          liveParts[0]!,
          textPart('streaming-part', 1, '进入后刚完成', 'complete'),
          textPart('final-part', 2, '最终总结', 'complete'),
        ],
      }),
    ],
    loading: false,
    readable: true,
    now: 70,
  });
  assert.deepEqual(
    step.reads.map((r) => r.partId),
    ['streaming-part', 'final-part'],
  );

  // 切换到新会话触发 stop。
  const switched = collectAutoReads(step.record, {
    sessionId: 's2',
    messages: [],
    loading: true,
    readable: true,
    now: 80,
  });
  assert.equal(switched.stop, true);
  assert.deepEqual(switched.reads, []);
});

test('新建私聊首次发消息：即使后台消息创建时间早于快照加载完成时刻，freshRunId 仍完整朗读', () => {
  let state = emptyAutoReaderRecord(10);
  state = collectAutoReads(state, {
    sessionId: null,
    messages: [],
    loading: false,
    readable: true,
    now: 20,
  }).record;

  // startTeamDirectRun 在 t=100 创建了消息，渲染端在 t=110 才切入 sessionId 并开始加载快照。
  let step = collectAutoReads(state, {
    sessionId: 'team-dm-a',
    messages: [],
    loading: true,
    readable: true,
    freshRunId: 'run-first',
    now: 110,
  });
  state = step.record;
  assert.equal(step.stop, true);
  assert.deepEqual(step.reads, []);

  // 快照返回时首段甚至整条回复已经完成（createdAt=100 < enteredAt=110）。
  step = collectAutoReads(state, {
    sessionId: 'team-dm-a',
    messages: [
      message('first-reply', 2, {
        sessionId: 'team-dm-a',
        runId: 'run-first',
        createdAt: 100,
        parts: [textPart('p1', 0, '你好，我是新同事')],
      }),
    ],
    loading: false,
    readable: true,
    freshRunId: 'run-first',
    now: 120,
  });
  assert.deepEqual(
    step.reads.map((r) => r.text),
    ['你好，我是新同事'],
  );
});

test('过滤同事内部来信回执、命令通知与本地压缩状态消息，超长原文截断且已知集合淘汰不重读', () => {
  let { record } = collectAutoReads(emptyAutoReaderRecord(1), {
    sessionId: 's1',
    messages: [],
    loading: false,
    readable: true,
    now: 10,
  });
  const longText = '代码块'.repeat(4000);
  const batch = [
    message('receipt', 1, { createdAt: 20, teamReceiptOnly: true }),
    message('notify', 2, { createdAt: 20, source: 'command-notification' }),
    message('compact', 3, {
      createdAt: 20,
      command: { requestKey: 'k', command: 'compact', modelVisible: false },
    }),
    message('visible', 4, {
      createdAt: 20,
      parts: [textPart('long', 0, longText)],
    }),
  ];
  let step = collectAutoReads(record, {
    sessionId: 's1',
    messages: batch,
    loading: false,
    readable: true,
    now: 25,
  });
  record = step.record;
  assert.deepEqual(
    step.reads.map((r) => r.partId),
    ['long'],
  );
  assert.equal(step.reads[0]!.text.length, SPEECH_MAX_TEXT_CHARS);

  // 追加超过 520 条新消息使早期 ID 从 known 集合淘汰，早期消息仍不会因流式刷新重复入队。
  const many = [
    ...batch,
    ...Array.from({ length: 530 }, (_, index) =>
      message(`m-${index + 5}`, index + 5, { createdAt: 30 + index }),
    ),
  ];
  step = collectAutoReads(record, {
    sessionId: 's1',
    messages: many,
    loading: false,
    readable: true,
    now: 600,
  });
  record = step.record;
  assert.equal(step.reads.length, 530);

  const replay = collectAutoReads(record, {
    sessionId: 's1',
    messages: many,
    loading: false,
    readable: true,
    now: 601,
  });
  assert.deepEqual(replay.reads, [], '淘汰出 known 的早期消息靠 sequence 基线保护不再重读');
});
