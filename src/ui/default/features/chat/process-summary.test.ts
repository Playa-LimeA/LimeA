import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessagePart } from '../../../../shared/contracts/chat.ts';
import type { ChatToolView } from '../../../../shared/contracts/tools/tool.ts';
import {
  getProcessActivity,
  isPinnedTool,
  latestTodo,
  ownsCompactInterruption,
  summarizeProcess,
} from './process-summary.ts';

let ordinal = 0;

function tool(
  name: string,
  status: ChatToolView['status'],
  extra: Partial<ChatToolView> = {},
): ChatMessagePart {
  const index = ordinal++;
  return {
    partId: `p${index}`,
    kind: 'tool',
    ordinal: index,
    text: '',
    state: status === 'running' ? 'streaming' : 'complete',
    startedAt: 0,
    endedAt: null,
    tool: {
      executionId: `e${index}`,
      stepId: 's',
      callId: `c${index}`,
      name: name as ChatToolView['name'],
      status,
      inputText: '',
      startedAt: 0,
      finishedAt: null,
      ...extra,
    },
  };
}

function text(content: string, kind: 'text' | 'reasoning' = 'text'): ChatMessagePart {
  const index = ordinal++;
  return {
    partId: `p${index}`,
    kind,
    ordinal: index,
    text: content,
    state: 'complete',
    startedAt: 0,
    endedAt: null,
  };
}

function nativeSearch(
  id: string,
  state: 'started' | 'completed',
  { stepId = 's', attemptId = null }: { stepId?: string; attemptId?: string | null } = {},
): ChatMessagePart {
  const index = ordinal++;
  return {
    partId: `p${index}`,
    kind: 'search',
    ordinal: index,
    text: JSON.stringify({
      observation: { type: 'activity', id, state },
      stepId,
      attemptId,
    }),
    state: 'complete',
    startedAt: 0,
    endedAt: null,
  };
}

const mutation = (action: 'created' | 'overwritten' | 'edited', filePath: string) =>
  ({
    type: 'file-mutation',
    action,
    filePath,
    bytesWritten: 1,
  }) as ChatToolView['result'];

test('文件按路径去重，本轮新建后再改的文件只算创建', () => {
  const summary = summarizeProcess([
    tool('Write', 'succeeded', {
      input: { file_path: 'src/a.ts', content: '' },
      result: mutation('created', 'src/a.ts'),
    }),
    tool('Edit', 'succeeded', {
      input: { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' },
      result: mutation('edited', 'src/a.ts'),
    }),
    tool('Edit', 'succeeded', { result: mutation('edited', 'src\\b.ts') }),
    tool('Edit', 'succeeded', { result: mutation('edited', './src/b.ts') }),
    tool('Write', 'succeeded', { result: mutation('overwritten', 'src/c.ts') }),
    tool('Read', 'succeeded', { input: { file_path: 'README.md' } }),
    tool('Read', 'succeeded', { input: { file_path: 'README.md' } }),
    tool('ReadImage', 'succeeded', { input: { file_path: 'a.png' } }),
  ]);
  assert.deepEqual(summary, { created: 1, edited: 2, read: 2 });
});

test('读取按结果路径归并，浏览器截图按各自的引用标识归并', () => {
  const image = (filePath: string, imageRefId: string): ChatToolView['result'] => ({
    type: 'image-reference',
    filePath,
    imageRefId,
    mediaType: 'image/png',
    sizeBytes: 1,
    sha256: 'a'.repeat(64),
  });
  const filePath = 'E:/project/notes.txt';
  const result: ChatToolView['result'] = {
    type: 'text',
    filePath,
    startLine: 1,
    endLine: 1,
    nextOffset: null,
    truncated: false,
    truncationReason: null,
    isPartialView: false,
    sizeBytes: 1,
  };
  assert.deepEqual(
    summarizeProcess([
      tool('Read', 'succeeded', { input: { file_path: 'notes.txt' }, result }),
      tool('Read', 'succeeded', { input: { file_path: filePath }, result }),
    ]),
    { read: 1 },
  );
  assert.deepEqual(
    summarizeProcess([
      tool('ReadImage', 'succeeded', {
        input: { file_path: 'screen.png' },
        result: image('E:/project/screen.png', 'image-file'),
      }),
      tool('ReadImage', 'succeeded', {
        input: { image_ref_id: 'image-file' },
        result: image('E:/project/screen.png', 'image-file'),
      }),
    ]),
    { read: 1 },
  );
  const screenshotReads = ['shot-1', 'shot-2', 'shot-1'].map((id) =>
    tool('ReadImage', 'succeeded', {
      input: { image_ref_id: id },
      result: image('browser-screenshot:page', id),
    }),
  );
  assert.deepEqual(summarizeProcess(screenshotReads), { read: 2 });
});

test('搜索、命令和网页按调用次数，打开的网页按网址去重', () => {
  const summary = summarizeProcess([
    tool('Glob', 'succeeded', { input: { pattern: '**/*.ts' } }),
    tool('Grep', 'succeeded', { input: { pattern: 'todo' } }),
    tool('WebSearch', 'succeeded', { input: { query: 'vite' } }),
    tool('WebSearch', 'succeeded', { input: { query: 'vite' } }),
    nativeSearch('n1', 'started'),
    nativeSearch('n1', 'completed'),
    tool('WebFetch', 'succeeded', { input: { url: 'https://a.example/' } }),
    tool('WebFetch', 'succeeded', { input: { url: 'https://a.example/' } }),
    tool('shell', 'succeeded', { input: { command: 'pnpm lint' } }),
    tool('shell', 'succeeded', { input: { command: 'pnpm lint' } }),
    tool('job', 'succeeded', { input: { action: 'status' } }),
  ]);
  assert.deepEqual(summary, {
    searchFiles: 2,
    searchWeb: 3,
    fetchWeb: 1,
    command: 2,
  });
});

test('原生搜索只统计完成记录，同一步重试或不同步骤复用调用标识时分开归并', () => {
  const first = { stepId: 'first-step', attemptId: 'first-attempt' };
  const retry = { ...first, attemptId: 'second-attempt' };
  const next = { ...retry, stepId: 'second-step' };
  const started = nativeSearch('search-id', 'started', first);
  assert.deepEqual(summarizeProcess([started]), {});
  const completed = nativeSearch('search-id', 'completed', first);
  assert.deepEqual(
    summarizeProcess([
      started,
      completed,
      completed,
      nativeSearch('search-id', 'completed', retry),
      nativeSearch('search-id', 'completed', next),
      nativeSearch('unfinished', 'started', next),
    ]),
    { searchWeb: 3 },
  );
});

test('插件、MCP、技能、子代理、知识库和浏览器各成一类，类别顺序固定', () => {
  const summary = summarizeProcess([
    tool('plugin_0123456789abcdef_draw', 'succeeded'),
    tool(`mcp_${'a'.repeat(48)}`, 'succeeded'),
    tool('Skill', 'succeeded', { input: { name: 'pdf' } }),
    tool('Skill', 'succeeded', { input: { name: 'pdf' } }),
    tool('SpawnAgent', 'succeeded'),
    tool('KnowledgeSearch', 'succeeded'),
    tool('BrowserRead', 'succeeded'),
    tool('Remember', 'succeeded'),
    tool('Read', 'succeeded', { input: { file_path: 'a' } }),
  ]);
  assert.deepEqual(Object.keys(summary), [
    'read',
    'skill',
    'agent',
    'knowledge',
    'browser',
    'mcp',
    'plugin',
    'other',
  ]);
  assert.equal(summary.skill, 1);
});

test('工具还在运行或未成功时不进入计数', () => {
  const summary = summarizeProcess([
    tool('shell', 'running', { input: { command: 'pnpm build' } }),
    tool('shell', 'queued'),
    tool('shell', 'failed', { input: { command: 'pnpm test' } }),
    tool('Edit', 'cancelled', { input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } }),
    tool('Read', 'unknown', { input: { file_path: 'b.ts' } }),
  ]);
  assert.deepEqual(summary, {});
});

test('待办、问题卡、抽查和生图不进入计数', () => {
  const summary = summarizeProcess([
    tool('Todo', 'succeeded'),
    tool('Ask', 'succeeded'),
    tool('PopQuiz', 'failed'),
    tool('GenerateImage', 'succeeded'),
    text('思考', 'reasoning'),
  ]);
  assert.deepEqual(summary, {});
});

test('所有状态的待办调用都不进摘要', () => {
  const result = summarizeProcess([
    tool('Todo', 'succeeded'),
    tool('Todo', 'failed'),
    tool('Todo', 'cancelled'),
    tool('Todo', 'unknown'),
    tool('Todo', 'running'),
  ]);
  assert.deepEqual(result, {});
});

test('计划取最后一次成功的待办，失败的调用不覆盖上一份', () => {
  const first = [{ id: 't1', content: '读取项目文件', state: 'active' as const }];
  const second = [
    { id: 't1', content: '读取项目文件', state: 'done' as const },
    { id: 't2', content: '更新令牌', state: 'active' as const },
  ];
  const todo = (items: typeof second) =>
    ({
      type: 'todo',
      items,
      summary: { total: items.length, pending: 0, active: 0, done: 0 },
    }) as ChatToolView['result'];
  assert.equal(latestTodo([text('a')]), null);
  assert.deepEqual(latestTodo([tool('Todo', 'succeeded', { result: todo(first) })]), first);
  assert.deepEqual(
    latestTodo([
      tool('Todo', 'succeeded', { result: todo(first) }),
      tool('Todo', 'succeeded', { result: todo(second) }),
      tool('Todo', 'failed'),
      tool('Todo', 'running'),
    ]),
    second,
  );
  assert.equal(latestTodo([tool('Todo', 'succeeded', { result: todo([]) })]), null);
});

test('待审批和待作答常驻，普通工具行收进时间线', () => {
  assert.equal(
    isPinnedTool(tool('shell', 'running', { approvalPending: true }).tool!, 'partial'),
    true,
  );
  assert.equal(
    isPinnedTool(tool('PopQuiz', 'running', { questionPending: true }).tool!, 'interrupted'),
    true,
  );
  assert.equal(isPinnedTool(tool('Todo', 'failed').tool!, 'complete'), false);
  assert.equal(isPinnedTool(tool('Read', 'failed').tool!, 'complete'), false);
  assert.equal(isPinnedTool(tool('shell', 'cancelled').tool!, 'interrupted'), false);
  assert.equal(isPinnedTool(tool('shell', 'unknown').tool!, 'interrupted'), false);
  assert.equal(isPinnedTool(tool('Read', 'succeeded').tool!, 'complete'), false);
  assert.equal(isPinnedTool(tool('shell', 'running').tool!, 'partial'), false);
});

test('询问和抽查历史随整轮完成收进时间线，活动与中断状态保留原展示', () => {
  for (const name of ['Ask', 'PopQuiz']) {
    const view = tool(name, 'succeeded').tool!;
    assert.equal(isPinnedTool(view, 'partial'), true);
    assert.equal(isPinnedTool(view, 'interrupted'), true);
    assert.equal(isPinnedTool(view, 'complete'), false);
  }
});

test('活动行区分等待首段、思考、回复与实际执行中的工具', () => {
  const current = (parts: ChatMessagePart[]) => getProcessActivity({ parts }).kind;
  const reasoning = { ...text('正在分析', 'reasoning'), state: 'streaming' as const };
  const reply = { ...text('开始回复'), state: 'streaming' as const };
  assert.equal(current([]), 'generating');
  assert.equal(current([reasoning]), 'thinking');
  assert.equal(current([reasoning, reply]), 'replying');
  assert.equal(current([text('上一模型步骤已完成'), tool('Edit', 'queued')]), 'generating');
  assert.equal(current([tool('shell', 'input-streaming')]), 'generating');
  assert.equal(current([tool('shell', 'running')]), 'runningCommand');
  assert.equal(current([tool('Write', 'running')]), 'writing');
  assert.equal(current([tool('Edit', 'running')]), 'editing');
  assert.equal(current([tool('shell', 'succeeded'), tool('job', 'running')]), 'usingTool');
  assert.equal(current([tool('SpawnAgent', 'succeeded')]), 'generating');
  assert.equal(current([tool('WaitAgents', 'running')]), 'waitingForAgents');
});

test('仅精简主会话的普通助手中断消息接管请求提示', () => {
  const interrupted = { role: 'assistant', status: 'interrupted' } as const;
  assert.equal(ownsCompactInterruption(interrupted, true), true);
  assert.equal(ownsCompactInterruption(interrupted, false), false);
  assert.equal(ownsCompactInterruption({ ...interrupted, status: 'partial' }, true), false);
  assert.equal(ownsCompactInterruption({ ...interrupted, role: 'user' }, true), false);
  assert.equal(
    ownsCompactInterruption({ ...interrupted, source: 'command-notification' }, true),
    false,
  );
  assert.equal(
    ownsCompactInterruption(
      {
        ...interrupted,
        command: { command: 'compact', requestKey: 'request', modelVisible: false },
      },
      true,
    ),
    false,
  );
  assert.equal(ownsCompactInterruption(undefined, true), false);
});

test('真实等待优先于工具和回复，混合运行时汇总当前操作数', () => {
  const parts = [tool('Read', 'running'), tool('Edit', 'running'), tool('shell', 'succeeded')];
  assert.deepEqual(getProcessActivity({ parts }), { kind: 'parallel', count: 2 });
  assert.deepEqual(
    getProcessActivity({ parts: [tool('Read', 'running'), tool('Read', 'running')] }),
    {
      kind: 'reading',
    },
  );
  const waitingForQuizContinue = { waitingForQuizContinue: true };
  assert.equal(getProcessActivity({ parts }, waitingForQuizContinue).kind, 'awaitingQuizContinue');
  parts.push(tool('Ask', 'running', { questionPending: true }));
  assert.equal(getProcessActivity({ parts }, waitingForQuizContinue).kind, 'awaitingAnswer');
  parts.push(tool('shell', 'running', { approvalPending: true }));
  assert.equal(getProcessActivity({ parts }, waitingForQuizContinue).kind, 'awaitingApproval');
});

test('仅在当前轮实际等待时呈现后台命令，下一段回复优先', () => {
  const waiting = { waitingForCommand: true };
  const parts = [tool('shell', 'succeeded')];
  assert.equal(getProcessActivity({ parts }, waiting).kind, 'waitingForCommand');
  parts.push({ ...text('命令结果已返回'), state: 'streaming' });
  assert.equal(getProcessActivity({ parts }, waiting).kind, 'replying');
});

test('原生搜索只追踪当前请求同调用的最新状态，回复流可与搜索完成衔接', () => {
  const options = { stepId: 's', attemptId: 'active' };
  const modelRequest = {
    runId: 'run',
    ...options,
    attempt: 2,
    maxAttempts: 3,
    state: 'requesting' as const,
    category: null,
    statusCode: null,
    stopReason: null,
    nextAttemptAt: null,
    revision: 2,
  };
  const parts = [nativeSearch('call', 'started', { ...options, attemptId: 'previous' })];
  assert.equal(getProcessActivity({ parts, modelRequest }).kind, 'generating');
  parts.push(nativeSearch('call', 'started', options));
  assert.equal(getProcessActivity({ parts, modelRequest }).kind, 'searchingWeb');
  assert.equal(
    getProcessActivity({ parts, modelRequest: { ...modelRequest, state: 'waiting' } }).kind,
    'retrying',
  );
  parts.push({ ...text('结果'), state: 'streaming', attemptId: 'active' });
  parts.push(nativeSearch('call', 'completed', options));
  assert.equal(getProcessActivity({ parts, modelRequest }).kind, 'replying');
});
