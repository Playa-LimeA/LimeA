import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessagePart } from '../../../../shared/contracts/chat.ts';
import type { ChatToolView } from '../../../../shared/contracts/tools/tool.ts';
import {
  currentActivity,
  firstLine,
  isPinnedTool,
  latestTodo,
  summarizeProcess,
  toolTarget,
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
  assert.deepEqual(summary.counts, { created: 1, edited: 2, read: 2 });
  assert.equal(summary.unsuccessful, 0);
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
    ]).counts,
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
    ]).counts,
    { read: 1 },
  );
  const screenshotReads = ['shot-1', 'shot-2', 'shot-1'].map((id) =>
    tool('ReadImage', 'succeeded', {
      input: { image_ref_id: id },
      result: image('browser-screenshot:page', id),
    }),
  );
  assert.deepEqual(summarizeProcess(screenshotReads).counts, { read: 2 });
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
  assert.deepEqual(summary.counts, {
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
  assert.deepEqual(summarizeProcess([started]).counts, {});
  assert.deepEqual(currentActivity([started], first), { kind: 'native-search', query: undefined });
  const completed = nativeSearch('search-id', 'completed', first);
  assert.deepEqual(currentActivity([started, completed], first), { kind: 'thinking' });
  assert.deepEqual(currentActivity([started], retry), { kind: 'thinking' });
  assert.deepEqual(
    summarizeProcess([
      started,
      completed,
      completed,
      nativeSearch('search-id', 'completed', retry),
      nativeSearch('search-id', 'completed', next),
      nativeSearch('unfinished', 'started', next),
    ]).counts,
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
  assert.deepEqual(Object.keys(summary.counts), [
    'read',
    'skill',
    'agent',
    'knowledge',
    'browser',
    'mcp',
    'plugin',
    'other',
  ]);
  assert.equal(summary.counts.skill, 1);
});

test('未结束的调用不计数，未成功的调用单独计数', () => {
  const summary = summarizeProcess([
    tool('shell', 'running', { input: { command: 'pnpm build' } }),
    tool('shell', 'queued'),
    tool('shell', 'failed', { input: { command: 'pnpm test' } }),
    tool('Edit', 'cancelled', { input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } }),
    tool('Read', 'unknown', { input: { file_path: 'b.ts' } }),
  ]);
  assert.deepEqual(summary.counts, {});
  assert.equal(summary.unsuccessful, 3);
});

test('待办、问题卡、抽查和生图不进入计数', () => {
  const summary = summarizeProcess([
    tool('Todo', 'succeeded'),
    tool('Ask', 'succeeded'),
    tool('PopQuiz', 'failed'),
    tool('GenerateImage', 'succeeded'),
    text('思考', 'reasoning'),
  ]);
  assert.deepEqual(summary, { counts: {}, unsuccessful: 0 });
});

test('未成功的待办单独计数，成功和运行中的待办不进摘要', () => {
  const result = summarizeProcess([
    tool('Todo', 'succeeded'),
    tool('Todo', 'failed'),
    tool('Todo', 'cancelled'),
    tool('Todo', 'unknown'),
    tool('Todo', 'running'),
  ]);
  assert.deepEqual(result, { counts: {}, unsuccessful: 3 });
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

test('活动行优先显示等待处理的项，其次是最近的过程正文', () => {
  const approval = tool('shell', 'running', { approvalPending: true });
  assert.deepEqual(currentActivity([text('先看看'), approval]), {
    kind: 'approval',
    part: approval,
  });
  assert.deepEqual(
    currentActivity([
      text('旧的说明'),
      tool('shell', 'succeeded'),
      text('## **Network** is up. Let me check `vite`.\n更多内容'),
      tool('shell', 'running', { input: { command: 'npm view vite' } }),
    ]),
    { kind: 'text', text: 'Network is up. Let me check vite.' },
  );
});

test('没有过程正文时显示正在执行的工具，再没有则是思考', () => {
  const running = tool('Read', 'running', { input: { file_path: 'src/app/main.ts' } });
  const activity = currentActivity([text('想一想', 'reasoning'), tool('Todo', 'running'), running]);
  assert.equal(activity.kind, 'tool');
  assert.equal(activity.kind === 'tool' && activity.part, running);
  assert.equal(toolTarget(running.tool!), 'main.ts');
  assert.deepEqual(currentActivity([text('想一想', 'reasoning')]), { kind: 'thinking' });
});

test('活动行只用当前尝试的正文，工具结束后回退思考', () => {
  const previous = { ...text('正在读旧文件'), attemptId: 'a1' };
  const completed = tool('Read', 'succeeded', { stepId: 's1' });
  const running = tool('Grep', 'running', { stepId: 's2' });
  const current = { ...text('开始搜索'), attemptId: 'a2' };
  const excluded = { ...text('中断的正文'), attemptId: 'a2', recoveryExcluded: true as const };
  const activeRequest = { stepId: 's2', attemptId: 'a2' };
  assert.deepEqual(currentActivity([previous, completed], activeRequest), { kind: 'thinking' });
  assert.deepEqual(currentActivity([previous, completed, running], activeRequest), {
    kind: 'tool',
    part: running,
    category: 'searchFiles',
  });
  const parallel = tool('Read', 'succeeded', { stepId: 's2' });
  assert.deepEqual(
    currentActivity([previous, completed, current, running, parallel, excluded], activeRequest),
    {
      kind: 'text',
      text: '开始搜索',
    },
  );
  assert.deepEqual(currentActivity([previous, completed, current, parallel], activeRequest), {
    kind: 'thinking',
  });
  assert.deepEqual(currentActivity([previous, completed, running]), {
    kind: 'tool',
    part: running,
    category: 'searchFiles',
  });
});

test('正文首行去掉 Markdown 标记并截断', () => {
  assert.equal(firstLine('\n```ts\n- [文档](https://a.example) 已更新'), '文档 已更新');
  assert.equal(firstLine('> 引用'), '引用');
  assert.equal(firstLine('a'.repeat(200), 10), 'aaaaaaaaa…');
  assert.equal(firstLine('   '), '');
});

test('等待处理、问题卡和未成功的调用常驻显示', () => {
  assert.equal(isPinnedTool(tool('shell', 'running', { approvalPending: true }).tool!), true);
  assert.equal(isPinnedTool(tool('Ask', 'succeeded').tool!), true);
  assert.equal(isPinnedTool(tool('Read', 'failed').tool!), true);
  assert.equal(isPinnedTool(tool('Read', 'succeeded').tool!), false);
  assert.equal(isPinnedTool(tool('shell', 'running').tool!), false);
});
