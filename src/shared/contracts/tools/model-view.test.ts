import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMMAND_MODEL_MAX_BYTES,
  COMMAND_PAGE_BYTES,
  type CommandResult,
  type JobResult,
} from '../commands.ts';
import type { AgentToolResult } from '../subagents.ts';
import type { McpResult } from '../mcp.ts';
import type { BrowserResult } from '../browser.ts';
import type { PluginToolResult } from './plugin.ts';
import type { ReadResult } from './read.ts';
import {
  EMPTY_TOOL_RESULT_MODEL_BUDGET,
  TOOL_RESULT_MODEL_MAX_BYTES,
  TOOL_RESULT_MODEL_RUN_BUDGET_BYTES,
  TOOL_RESULT_MODEL_VIEW_VERSION,
  TOOL_RESULT_PRESSURE_PRUNE_MAX_BYTES,
  TOOL_RESULT_PRESSURE_PRUNE_THRESHOLD_BYTES,
  toolResultPressurePrunable,
  modelToolResultOutput,
  reduceToolResultModelView,
  type ToolResultModelBudget,
} from './model-view.ts';
import { modelVisibleToolResult, parseToolResult, type ToolResult } from './tool.ts';

const encoder = new TextEncoder();
const bytes = (value: string) => encoder.encode(value).byteLength;

function parseOutput(output: string): Record<string, unknown> {
  const parsed = JSON.parse(output) as Record<string, unknown>;
  assert.equal(typeof parsed, 'object');
  return parsed;
}

function isWellFormedOutput(output: string): boolean {
  for (const character of output) {
    const code = character.codePointAt(0)!;
    assert.ok(code >= 0 && code <= 0x10ffff);
  }
  return true;
}

function readResult(overrides: Partial<ReadResult> = {}): ReadResult {
  return {
    type: 'text',
    filePath: 'notes.txt',
    content: '1\thello\n2\tworld',
    startLine: 1,
    endLine: 2,
    nextOffset: null,
    truncated: false,
    truncationReason: null,
    isPartialView: false,
    sizeBytes: 12,
    mtimeMs: 100,
    revision: 'a'.repeat(64),
    ...overrides,
  };
}

function linePage(startLine: number, lineCount: number, width = 180): string {
  return Array.from(
    { length: lineCount },
    (_, index) => `${startLine + index}\t${'x'.repeat(width)}`,
  ).join('\n');
}

function commandResult(overrides: Partial<CommandResult> = {}): CommandResult {
  return {
    type: 'command',
    executionId: 'exec-1',
    jobId: 'job-1',
    status: 'exited',
    exitCode: 0,
    terminationReason: null,
    cleanupState: 'not-required',
    shell: {
      id: 'shell',
      dialect: 'pwsh',
      file: 'pwsh.exe',
      args: [],
      name: 'PowerShell',
      version: '7',
      platform: 'win32',
    },
    stdout: 'ok',
    stderr: '',
    stdoutBytes: 2,
    stderrBytes: 0,
    persistedBytes: 2,
    captureTruncated: false,
    viewTruncated: false,
    stdoutPath: null,
    stderrPath: null,
    logVersion: 'v1',
    startedAt: 1,
    finishedAt: 2,
    deadlineAt: null,
    ...overrides,
  };
}

test('untruncated projections stay byte-identical to modelVisibleToolResult', () => {
  const executionId = 'exec-1';
  const samples: [string, unknown][] = [
    ['Read', readResult()],
    ['shell', commandResult()],
    ['Grep', { type: 'grep', mode: 'files_with_matches', files: ['a.ts'] }],
    ['Glob', { type: 'glob', files: ['a.ts'] }],
    ['WebSearch', { type: 'web-search', query: 'q', sources: [] }],
    ['WebFetch', { type: 'web-fetch', content: 'hello', contentBytes: 5 }],
    ['Skill', { type: 'skill', name: 'skill', content: 'body' }],
    ['WaitAgents', { type: 'subagents', tasks: [], cursor: 0 }],
    ['mcp_test', { type: 'mcp', text: ['result'], omitted: [], truncated: false }],
    ['plugin_0123456789abcdef_demo', { type: 'plugin', data: { ok: true } }],
    ['Todo', { type: 'todo', items: [], summary: { total: 0, pending: 0, active: 0, done: 0 } }],
    [
      'Edit',
      {
        type: 'file-mutation',
        action: 'edited',
        filePath: 'a.ts',
        bytesWritten: 1,
        diffPreview: { lines: [], truncated: false },
      },
    ],
    [
      'ReadImage',
      {
        type: 'image-reference',
        imageRefId: 'img-1',
        filePath: 'a.png',
        mediaType: 'image/png',
        sizeBytes: 10,
        sha256: 'a'.repeat(64),
        width: 1,
        height: 1,
      },
    ],
    [
      'GenerateImage',
      {
        type: 'generated-image',
        image: {
          type: 'image-reference',
          imageRefId: 'img-2',
          filePath: 'b.png',
          mediaType: 'image/png',
          sizeBytes: 10,
          sha256: 'b'.repeat(64),
          width: 1,
          height: 1,
        },
        output: { status: 'saved', path: 'b.png' },
      },
    ],
  ];
  for (const [toolName, raw] of samples) {
    const expected = JSON.stringify(modelVisibleToolResult(raw as ToolResult, executionId));
    const step = reduceToolResultModelView({
      toolName,
      rawResult: raw,
      executionId,
      budget: EMPTY_TOOL_RESULT_MODEL_BUDGET,
    });
    assert.equal(step.output, expected, toolName);
    assert.equal(step.truncated, false, toolName);
  }
});

test('exempt results ignore trimming and do not consume the per-run budget', () => {
  const nearlyFull: ToolResultModelBudget = {
    usedBytes: TOOL_RESULT_MODEL_RUN_BUDGET_BYTES - 1,
  };
  const exempt: unknown[] = [
    {
      type: 'image-reference',
      imageRefId: 'img-1',
      filePath: 'a.png',
      mediaType: 'image/png',
      sizeBytes: 10,
      sha256: 'a'.repeat(64),
      width: 1,
      height: 1,
    },
    {
      type: 'generated-image',
      image: {
        type: 'image-reference',
        imageRefId: 'img-2',
        filePath: 'b.png',
        mediaType: 'image/png',
        sizeBytes: 10,
        sha256: 'b'.repeat(64),
        width: 1,
        height: 1,
      },
      output: { status: 'saved', path: 'b.png' },
    },
    { type: 'knowledge', content: '知'.repeat(40000) },
    { type: 'context-archive', content: '归档'.repeat(20000) },
    { type: 'ask-answer', answers: {} },
    { type: 'pop-quiz-answer', answers: [] },
    { type: 'pop-quiz-graded', grades: [] },
    { type: 'team-letter', messageId: 'm', to: 'b', delivered: true },
    { type: 'team-members', members: [] },
    { type: 'team-skill-list', skills: [] },
    { type: 'team-skill-install', skill: 'x' },
    { type: 'team-work-task', taskId: 't' },
    { type: 'team-work-status', taskId: 't', status: 'pending' },
    { type: 'team-work-answer', taskId: 't', status: 'answered' },
  ];
  for (const raw of exempt) {
    const stored = raw as { type: string };
    const step = reduceToolResultModelView({
      toolName: 'ExemptTool',
      rawResult: raw,
      executionId: 'exec',
      budget: nearlyFull,
    });
    assert.equal(
      step.output,
      JSON.stringify(modelVisibleToolResult(raw as ToolResult, 'exec')),
      stored.type,
    );
    assert.equal(step.truncated, false, stored.type);
    assert.equal(step.budget, nearlyFull, stored.type);
  }
});

test('Read projection truncates by whole lines, rewrites page fields, and is recoverable/idempotent', () => {
  const totalLines = 500;
  const rawContent = linePage(1, totalLines);
  const rawLarger = readResult({
    content: rawContent,
    endLine: totalLines,
    sizeBytes: bytes(rawContent),
  });
  const snapshotBefore = structuredClone(rawLarger);
  const output = modelToolResultOutput({ toolName: 'Read', rawResult: rawLarger });
  assert.deepEqual(rawLarger, snapshotBefore);
  assert.ok(bytes(output) <= TOOL_RESULT_MODEL_MAX_BYTES);
  assert.equal(isWellFormedOutput(output), true);
  const parsed = parseOutput(output);
  assert.equal(parsed.type, 'text');
  assert.equal(parsed.filePath, rawLarger.filePath);
  assert.equal(parsed.startLine, 1);
  assert.equal(parsed.sizeBytes, rawLarger.sizeBytes);
  assert.equal(parsed.mtimeMs, rawLarger.mtimeMs);
  assert.equal(parsed.revision, rawLarger.revision);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.truncationReason, 'bytes');
  assert.equal(parsed.isPartialView, true);
  const endLine = parsed.endLine as number;
  const nextOffset = parsed.nextOffset as number;
  assert.ok(endLine > 0 && endLine < totalLines);
  assert.equal(nextOffset, endLine + 1);
  const lines = String(parsed.content).split('\n');
  assert.equal(lines.length, endLine);
  for (let index = 0; index < lines.length; index++)
    assert.equal(lines[index], rawContent.split('\n')[index]);
  const modelView = parsed.modelView as Record<string, unknown>;
  assert.equal(modelView.version, TOOL_RESULT_MODEL_VIEW_VERSION);
  assert.equal(modelView.truncated, true);
  assert.ok((modelView.omittedBytes as number) > 0);
  assert.match(String(modelView.notice), /64 KiB/);
  assert.match(String(modelView.readback), new RegExp(`offset=${nextOffset}`));

  // 续读下一页能拿到剩余所有行，且不存在半行截断。
  const remaining = rawContent.split('\n').slice(endLine);
  const nextRaw = readResult({
    content: remaining.join('\n'),
    startLine: nextOffset,
    endLine: totalLines,
    sizeBytes: rawLarger.sizeBytes,
  });
  const nextOutput = modelToolResultOutput({ toolName: 'Read', rawResult: nextRaw });
  const nextParsed = parseOutput(nextOutput);
  assert.equal(nextParsed.startLine, nextOffset);
  assert.equal(nextParsed.content, remaining.join('\n'));
  assert.equal(nextParsed.truncated, false);

  // 幂等：把模型视图再次传入不会重复截断或改变结构。
  assert.equal(modelToolResultOutput({ toolName: 'Read', rawResult: parsed }), output);
});

test('Read projection handles a single line that exceeds the model view by cutting mid-line explicitly', () => {
  const longLine = `1\t${'长'.repeat(30000)}`;
  const rawSingle = readResult({
    content: longLine,
    endLine: 1,
    sizeBytes: bytes(longLine),
  });
  const output = modelToolResultOutput({ toolName: 'Read', rawResult: rawSingle });
  assert.ok(bytes(output) <= TOOL_RESULT_MODEL_MAX_BYTES);
  const parsed = parseOutput(output);
  const content = String(parsed.content);
  assert.ok(content.startsWith('1\t'));
  assert.ok(content.length < longLine.length);
  assert.equal(longLine.startsWith(content), true);
  assert.equal(parsed.endLine, 1);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.truncationReason, 'bytes');
  assert.equal(parsed.isPartialView, true);
  assert.equal(parsed.nextOffset, null);
  const modelView = parsed.modelView as Record<string, unknown>;
  assert.match(String(modelView.notice), /mid-line/);
  assert.equal(isWellFormedOutput(output), true);

  const rawTwoLines = readResult({
    content: `${longLine}\n2\tnext`,
    endLine: 2,
    sizeBytes: bytes(longLine) + 2,
  });
  const twoOutput = modelToolResultOutput({ toolName: 'Read', rawResult: rawTwoLines });
  const twoParsed = parseOutput(twoOutput);
  assert.equal(twoParsed.nextOffset, 2);
  const twoView = twoParsed.modelView as Record<string, unknown>;
  assert.match(String(twoView.readback), /offset=2/);
  assert.match(String(twoView.notice), /offset=2/);
});

test('shell/job projections trim stdout and stderr while preserving every contract field', () => {
  const stdout = `中文😀\n${'a'.repeat(40000)}`;
  const stderr = '错误'.repeat(12000);
  const base = commandResult({
    stdout,
    stderr,
    stdoutBytes: bytes(stdout),
    stderrBytes: bytes(stderr),
    persistedBytes: bytes(stdout) + bytes(stderr),
    status: 'exited',
  });
  const output = modelToolResultOutput({ toolName: 'shell', rawResult: base });
  assert.ok(bytes(output) <= COMMAND_MODEL_MAX_BYTES);
  assert.equal(isWellFormedOutput(output), true);
  const parsed = parseOutput(output);
  for (const [key, value] of Object.entries(base)) {
    if (key === 'stdout' || key === 'stderr' || key === 'viewTruncated') continue;
    assert.deepEqual(parsed[key], value, key);
  }
  assert.equal(parsed.viewTruncated, true);
  assert.ok(stdout.startsWith(String(parsed.stdout)));
  assert.ok(stderr.startsWith(String(parsed.stderr)));
  const modelView = parsed.modelView as Record<string, unknown>;
  assert.match(String(modelView.notice), /48 KiB/);
  const readback = String(modelView.readback);
  assert.match(readback, /job\(action="output"/);
  assert.match(readback, /execution_id="exec-1"/);
  assert.match(readback, new RegExp(`max_bytes=${COMMAND_PAGE_BYTES}`));
  assert.match(readback, /cursor=0/);

  const job = {
    ...base,
    type: 'job',
    action: 'output',
    totalBytes: base.persistedBytes,
    nextCursor: 'next',
    startByte: 0,
    endByte: base.persistedBytes,
    more: true,
  } as unknown as JobResult;
  const jobOutput = modelToolResultOutput({ toolName: 'job', rawResult: job });
  assert.ok(bytes(jobOutput) <= COMMAND_MODEL_MAX_BYTES);
  const jobParsed = parseOutput(jobOutput);
  assert.equal(jobParsed.action, 'output');
  assert.equal(jobParsed.nextCursor, 'next');
  assert.match(String((jobParsed.modelView as Record<string, unknown>).readback), /max_bytes=8192/);
});

test('Browser projection trims the serialized content tree structurally and keeps observation metadata', () => {
  const tree = Array.from({ length: 80 }, (_, index) => ({
    id: `node-${index}`,
    ref: `e${index}`,
    role: 'button',
    frameId: index % 2 === 0 ? 'frame-1' : 'frame-2',
    name: `按钮${index}-${'内容'.repeat(325)}`,
  }));
  const payload = {
    mode: 'overview',
    observation: { current: true, canAct: true, capturedAt: 1, expiresAt: 2 },
    tree,
    frames: [
      { frameId: 'frame-1', url: 'https://a.test', authorized: true, urlTruncated: false },
      { frameId: 'frame-2', url: 'https://b.test', authorized: true, urlTruncated: false },
      { frameId: 'frame-unused', url: 'https://c.test', authorized: true, urlTruncated: false },
    ],
    page: { offset: 0, returned: 80, total: 100, nextOffset: 80 },
    matchedNodes: 80,
    omittedNodes: 0,
    limitations: [],
    note: 'note',
  };
  const base: BrowserResult = {
    type: 'browser',
    action: 'read',
    pageId: 'page-1',
    observationId: 'obs-1',
    outcome: 'completed',
    content: JSON.stringify(payload),
  };
  const output = modelToolResultOutput({
    toolName: 'BrowserRead',
    rawResult: base,
    executionId: 'exec-b',
  });
  assert.ok(bytes(output) <= TOOL_RESULT_MODEL_MAX_BYTES);
  const parsed = parseOutput(output);
  assert.equal(parsed.pageId, 'page-1');
  assert.equal(parsed.observationId, 'obs-1');
  const trimmed = JSON.parse(String(parsed.content)) as typeof payload;
  assert.deepEqual(trimmed.observation, payload.observation);
  assert.ok(trimmed.page.returned > 0 && trimmed.page.returned < 80);
  assert.equal(trimmed.page.nextOffset, trimmed.page.returned);
  assert.equal(trimmed.page.offset, 0);
  assert.equal(trimmed.tree.length, trimmed.page.returned);
  const frameIds = new Set<string>();
  const collectFrames = (nodes: unknown[]) => {
    for (const item of nodes) {
      const node = item as { frameId?: string; children?: unknown[] };
      if (node.frameId) frameIds.add(node.frameId);
      if (node.children) collectFrames(node.children);
    }
  };
  collectFrames(trimmed.tree);
  assert.deepEqual(
    trimmed.frames.map((frame) => frame.frameId),
    payload.frames.map((frame) => frame.frameId).filter((id) => frameIds.has(id)),
  );
  const modelView = parsed.modelView as Record<string, unknown>;
  assert.match(String(modelView.readback), /observationId="obs-1"/);
  assert.match(String(modelView.readback), new RegExp(`offset=${trimmed.page.nextOffset}`));
  assert.match(String(modelView.notice), /truncated browser content/);
});

test('Browser projection stops continuing observation reads once the observation is no longer valid', () => {
  const tree = Array.from({ length: 80 }, (_, index) => ({
    id: `node-${index}`,
    role: 'button',
    frameId: 'frame-1',
    name: '内容'.repeat(325),
  }));
  const payload = {
    mode: 'overview',
    observation: { current: false, canAct: false, capturedAt: 1, expiresAt: 2 },
    tree,
    frames: [],
    page: { offset: 0, returned: 80, total: 80, nextOffset: null },
    matchedNodes: 80,
    omittedNodes: 0,
    limitations: [],
    note: 'note',
  };
  const output = modelToolResultOutput({
    toolName: 'BrowserRead',
    rawResult: {
      type: 'browser',
      action: 'read',
      pageId: 'page-1',
      observationId: 'obs-expired',
      outcome: 'completed',
      content: JSON.stringify(payload),
    },
  });
  const parsed = parseOutput(output);
  const modelView = parsed.modelView as Record<string, unknown>;
  assert.doesNotMatch(String(modelView.readback), /observationId/);
  assert.match(String(modelView.notice), /no longer valid/);
  const trimmed = JSON.parse(String(parsed.content)) as {
    tree: unknown[];
    page: { returned: number; nextOffset: number | null; offset: number; total: number };
  };
  assert.ok(trimmed.page.returned > 0 && trimmed.page.returned < 80);
  assert.equal(trimmed.page.nextOffset, null);
});

test('Subagent projection keeps identity fields, trims results, and hints SendAgent without fake paths', () => {
  const longResult = `结果：${'x'.repeat(80000)}`;
  const raw: AgentToolResult = {
    type: 'subagents',
    tasks: [
      {
        taskId: 'task-1',
        agentId: 'agent-1',
        title: '长任务',
        status: 'completed',
        modelId: 'model-a',
        result: longResult,
        errorCode: null,
      },
      {
        taskId: 'task-2',
        agentId: 'agent-2',
        title: '短任务',
        status: 'completed',
        modelId: 'model-b',
        result: '短结果',
        errorCode: null,
      },
    ],
    cursor: 2,
  };
  const output = modelToolResultOutput({ toolName: 'WaitAgents', rawResult: raw });
  assert.ok(bytes(output) <= TOOL_RESULT_MODEL_MAX_BYTES);
  assert.equal(isWellFormedOutput(output), true);
  const parsed = parseOutput(output);
  const tasks = parsed.tasks as AgentToolResult['tasks'];
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0]!.taskId, 'task-1');
  assert.equal(tasks[0]!.agentId, 'agent-1');
  assert.equal(tasks[0]!.title, '长任务');
  assert.equal(tasks[0]!.status, 'completed');
  assert.equal(tasks[0]!.modelId, 'model-a');
  assert.equal(tasks[0]!.errorCode, null);
  assert.ok(longResult.startsWith(tasks[0]!.result!));
  assert.ok((tasks[0]!.result?.length ?? 0) < longResult.length);
  assert.equal(tasks[1]!.result, '短结果');
  assert.equal('filePath' in tasks[0]!, false);
  const modelView = parsed.modelView as Record<string, unknown>;
  assert.match(String(modelView.readback), /SendAgent\(agentId="agent-1"/);
  assert.match(String(modelView.notice), /SendAgent/);
});

test('MCP and plugin projections keep identity fields and bound structured data', () => {
  const mcp: McpResult = {
    type: 'mcp',
    version: 1,
    serverId: '00000000-0000-4000-8000-000000000000',
    serverName: 'server',
    toolName: 'search',
    definitionHash: 'hash',
    text: [`第一段${'x'.repeat(120000)}`, '第二段'.repeat(2000)],
    structuredContent: {
      items: Array.from({ length: 200 }, (_, index) => ({ id: index, text: '内容'.repeat(80) })),
      abc: 1,
    },
    omitted: ['attachments'],
    truncated: false,
  };
  const mcpOutput = modelToolResultOutput({ toolName: 'mcp_search', rawResult: mcp });
  assert.ok(bytes(mcpOutput) <= TOOL_RESULT_MODEL_MAX_BYTES);
  const mcpParsed = parseOutput(mcpOutput);
  assert.equal(mcpParsed.serverId, mcp.serverId);
  assert.equal(mcpParsed.serverName, mcp.serverName);
  assert.equal(mcpParsed.toolName, mcp.toolName);
  assert.equal(mcpParsed.definitionHash, mcp.definitionHash);
  assert.equal(mcpParsed.truncated, true);
  assert.deepEqual(mcpParsed.omitted, mcp.omitted);
  const summary = mcpParsed.structuredContent as Record<string, unknown>;
  assert.equal(summary.omitted, true);
  assert.equal(summary.kind, 'object');
  assert.ok(bytes(JSON.stringify(summary)) <= 2048);
  assert.ok(Array.isArray(mcpParsed.text));
  assert.ok((mcpParsed.text as string[]).join('').length < mcp.text.join('').length);
  assert.ok((mcpParsed.modelView as Record<string, unknown>).notice);

  const plugin: PluginToolResult = {
    type: 'plugin',
    pluginId: 'plugin-1',
    toolId: 'fetch',
    title: 'Fetch',
    data: { result: `数据${'y'.repeat(80000)}`, items: [1, 2, 3] },
  };
  const pluginOutput = modelToolResultOutput({
    toolName: 'plugin_0123456789abcdef_fetch',
    rawResult: plugin,
  });
  assert.ok(bytes(pluginOutput) <= TOOL_RESULT_MODEL_MAX_BYTES);
  const pluginParsed = parseOutput(pluginOutput);
  assert.equal(pluginParsed.pluginId, 'plugin-1');
  assert.equal(pluginParsed.toolId, 'fetch');
  assert.equal(pluginParsed.title, 'Fetch');
  assert.equal((pluginParsed.data as Record<string, unknown>).omitted, true);
  assert.ok((pluginParsed.modelView as Record<string, unknown>).notice);
});

test('search/web/skill projections preserve their schema invariants when trimmed', () => {
  const files = Array.from(
    { length: 80 },
    (_, index) => `long/path/to/file-${index}-${'f'.repeat(280)}.ts`,
  );
  const globRaw = {
    type: 'glob',
    rootPath: '/',
    files,
    visitedEntries: 1000,
    matchedFiles: files.length,
    scanComplete: true,
    truncated: false,
    truncationReason: null,
  };
  const globOutput = modelToolResultOutput({ toolName: 'Glob', rawResult: globRaw });
  assert.ok(bytes(globOutput) <= 20 * 1024);
  const globParsed = parseOutput(globOutput);
  assert.deepEqual(globParsed.files, files.slice(0, (globParsed.files as string[]).length));
  assert.equal(globParsed.truncated, true);
  assert.equal(globParsed.truncationReason, 'byte-limit');
  delete globParsed.modelView;
  assert.ok(parseToolResult('Glob', globParsed));

  const entries = Array.from({ length: 200 }, (_, index) => ({
    path: `src/file-${index}.ts`,
    lineNumber: index + 1,
    text: `内容${'g'.repeat(100)}`,
    isContext: false,
  }));
  const grepRaw = {
    type: 'grep',
    rootPath: '/',
    mode: 'content',
    files: [],
    entries,
    observedMatches: entries.length,
    appliedLimit: 200,
    appliedOffset: 0,
    scanComplete: true,
    truncated: false,
    truncationReason: null,
  };
  const grepOutput = modelToolResultOutput({ toolName: 'Grep', rawResult: grepRaw });
  assert.ok(bytes(grepOutput) <= 20 * 1024);
  const grepParsed = parseOutput(grepOutput);
  assert.equal(grepParsed.truncated, true);
  assert.equal(grepParsed.truncationReason, 'byte-limit');
  assert.ok((grepParsed.entries as unknown[]).length < entries.length);
  delete grepParsed.modelView;
  assert.ok(parseToolResult('Grep', grepParsed));

  const sources = Array.from({ length: 10 }, (_, index) => ({
    title: `title-${index}-${'t'.repeat(500)}`,
    url: `https://example.test/${index}`,
    snippet: `摘要${'s'.repeat(1590)}`,
  }));
  const searchRaw = {
    type: 'web-search',
    query: 'query',
    providerId: 'p',
    providerName: 'Provider',
    providerVersion: '1',
    configRevision: 1,
    sources,
    truncated: false,
  };
  const searchOutput = modelToolResultOutput({ toolName: 'WebSearch', rawResult: searchRaw });
  assert.ok(bytes(searchOutput) <= 20 * 1024);
  const searchParsed = parseOutput(searchOutput);
  assert.equal(searchParsed.truncated, true);
  delete searchParsed.modelView;
  assert.ok(parseToolResult('WebSearch', searchParsed));

  const fetchContent = `页面${'c'.repeat(50000)}`;
  const fetchRaw = {
    type: 'web-fetch',
    url: 'https://example.test',
    finalUrl: 'https://example.test',
    status: 200,
    title: 'title',
    siteName: 'site',
    byline: null,
    excerpt: null,
    content: fetchContent,
    contentBytes: bytes(fetchContent),
    bodyTruncated: false,
    redirectBlocked: false,
    redirectUrl: null,
  };
  const fetchOutput = modelToolResultOutput({ toolName: 'WebFetch', rawResult: fetchRaw });
  assert.ok(bytes(fetchOutput) <= 30_000);
  const fetchParsed = parseOutput(fetchOutput);
  assert.equal(fetchParsed.contentBytes, bytes(String(fetchParsed.content)));
  assert.ok(fetchContent.startsWith(String(fetchParsed.content)));
  delete fetchParsed.modelView;
  assert.ok(parseToolResult('WebFetch', fetchParsed));

  const skillRaw = {
    type: 'skill',
    name: 'demo',
    content: `技能${'k'.repeat(50000)}`,
    references: Array.from({ length: 64 }, (_, index) => `ref-${index}-${'r'.repeat(40)}.md`),
    scripts: Array.from({ length: 64 }, (_, index) => `script-${index}-${'s'.repeat(40)}.js`),
    assets: Array.from({ length: 64 }, (_, index) => `asset-${index}-${'a'.repeat(40)}.png`),
    truncated: false,
  };
  const skillOutput = modelToolResultOutput({ toolName: 'Skill', rawResult: skillRaw });
  assert.ok(bytes(skillOutput) <= 30_000);
  const skillParsed = parseOutput(skillOutput);
  assert.equal(skillParsed.truncated, true);
  delete skillParsed.modelView;
  assert.ok(parseToolResult('Skill', skillParsed));
});

test('unknown or non-structured results fall back to a bounded JSON envelope', () => {
  const raw = { type: 'future-tool', payload: `载荷${'z'.repeat(90000)}`, count: 2 };
  const output = modelToolResultOutput({ toolName: 'FutureTool', rawResult: raw });
  assert.ok(bytes(output) <= TOOL_RESULT_MODEL_MAX_BYTES);
  assert.equal(isWellFormedOutput(output), true);
  const parsed = parseOutput(output);
  assert.equal(parsed.type, 'tool-result');
  assert.equal(parsed.tool, 'FutureTool');
  assert.equal(typeof parsed.preview, 'string');
  assert.ok(String(parsed.preview).length > 0);
  assert.equal((parsed.modelView as Record<string, unknown>).truncated, true);
  assert.ok(Number((parsed.modelView as Record<string, unknown>).omittedBytes) > 0);

  const primitive = '😀'.repeat(30000);
  const primitiveOutput = modelToolResultOutput({ toolName: 'RawString', rawResult: primitive });
  assert.ok(bytes(primitiveOutput) <= TOOL_RESULT_MODEL_MAX_BYTES);
  assert.equal(isWellFormedOutput(primitiveOutput), true);
  assert.equal(parseOutput(primitiveOutput).tool, 'RawString');

  const smallUnknown = { type: 'future-tool', ok: true };
  assert.equal(
    modelToolResultOutput({ toolName: 'FutureTool', rawResult: smallUnknown }),
    JSON.stringify(smallUnknown),
  );
});

test('per-run cumulative budget degrades later results without rewriting earlier output', () => {
  const results = Array.from({ length: 6 }, (_, index) =>
    commandResult({
      executionId: `exec-${index}`,
      stdout: `${index}:${'a'.repeat(40000)}`,
      stdoutBytes: 40002,
      persistedBytes: 40002,
      status: 'exited',
    }),
  );
  const outputs: string[] = [];
  let budget: ToolResultModelBudget = EMPTY_TOOL_RESULT_MODEL_BUDGET;
  let degradedAt = -1;
  for (let index = 0; index < results.length; index++) {
    const step = reduceToolResultModelView({
      toolName: 'shell',
      rawResult: results[index]!,
      executionId: `exec-${index}`,
      budget,
    });
    outputs.push(step.output);
    budget = step.budget;
    if (step.truncated && degradedAt < 0) degradedAt = index;
    if (index === 1) {
      const exempt = reduceToolResultModelView({
        toolName: 'ReadImage',
        rawResult: { type: 'image-reference', mediaType: 'image/png', width: 1, height: 1 },
        executionId: 'img-1',
        budget,
      });
      assert.equal(exempt.budget, budget);
    }
  }
  assert.ok(degradedAt > 0 && degradedAt < results.length);
  for (let index = 0; index < degradedAt; index++) {
    assert.equal(
      outputs[index],
      JSON.stringify(modelVisibleToolResult(results[index]! as ToolResult)),
    );
  }
  for (let index = degradedAt; index < results.length; index++) {
    const parsed = parseOutput(outputs[index]!);
    assert.equal(parsed.stdout, '');
    assert.equal(parsed.stderr, '');
    assert.equal(parsed.viewTruncated, true);
    const modelView = parsed.modelView as Record<string, unknown>;
    assert.match(String(modelView.notice), /Per-run model budget/);
    assert.match(String(modelView.notice), /192 KiB/);
    assert.ok(Number(modelView.omittedBytes) > 0);
    assert.ok(bytes(outputs[index]!) < 2048);
  }
  assert.ok(budget.usedBytes >= degradedAt * 40000);
  assert.ok(budget.usedBytes < TOOL_RESULT_MODEL_RUN_BUDGET_BYTES);
});

test('per-run budget boundary counts the exact emitted bytes', () => {
  const raw = commandResult({ executionId: 'exact', stdout: 'abcdef', stderr: '' });
  const full = JSON.stringify(modelVisibleToolResult(raw as ToolResult));
  const fullBytes = bytes(full);
  const exact = reduceToolResultModelView({
    toolName: 'shell',
    rawResult: raw,
    budget: { usedBytes: TOOL_RESULT_MODEL_RUN_BUDGET_BYTES - fullBytes },
  });
  assert.equal(exact.output, full);
  assert.equal(exact.truncated, false);
  assert.equal(exact.budget.usedBytes, TOOL_RESULT_MODEL_RUN_BUDGET_BYTES);

  const over = reduceToolResultModelView({
    toolName: 'shell',
    rawResult: raw,
    budget: { usedBytes: TOOL_RESULT_MODEL_RUN_BUDGET_BYTES - fullBytes + 1 },
  });
  assert.equal(over.truncated, true);
  const parsed = parseOutput(over.output);
  assert.equal(parsed.stdout, '');
  assert.match(
    String((parsed.modelView as Record<string, unknown>).notice),
    /Per-run model budget/,
  );
});

test('Read degradation keeps compact metadata for the write freshness check', () => {
  const raw = readResult({ content: linePage(1, 20, 30), endLine: 20 });
  const full = JSON.stringify(modelVisibleToolResult(raw as ToolResult));
  const step = reduceToolResultModelView({
    toolName: 'Read',
    rawResult: raw,
    budget: { usedBytes: TOOL_RESULT_MODEL_RUN_BUDGET_BYTES - bytes(full) + 1 },
  });
  assert.equal(step.truncated, true);
  const parsed = parseOutput(step.output);
  assert.equal(parsed.type, 'text');
  assert.equal(parsed.content, '');
  assert.equal(parsed.filePath, raw.filePath);
  assert.equal(parsed.startLine, 1);
  assert.equal(parsed.nextOffset, 1);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.truncationReason, 'bytes');
  assert.equal(parsed.isPartialView, true);
  assert.equal(parsed.sizeBytes, raw.sizeBytes);
  assert.equal(parsed.mtimeMs, raw.mtimeMs);
  assert.equal(parsed.revision, raw.revision);
  assert.ok((parsed.modelView as Record<string, unknown>).notice);
});

test('budget-degraded receipts stay compact and never leak large structured payloads', () => {
  const nearlyFull: ToolResultModelBudget = {
    usedBytes: TOOL_RESULT_MODEL_RUN_BUDGET_BYTES - 10,
  };
  const mcp = {
    type: 'mcp',
    version: 1,
    serverId: 'server',
    serverName: 'name',
    toolName: 'tool',
    definitionHash: 'hash',
    text: ['正文'],
    structuredContent: {
      payload: '结'.repeat(60000),
      nested: { items: Array.from({ length: 500 }, (_, index) => `v-${index}`) },
    },
    omitted: ['attachments'],
    truncated: false,
  };
  const mcpStep = reduceToolResultModelView({
    toolName: 'mcp_tool',
    rawResult: mcp,
    budget: nearlyFull,
  });
  assert.equal(mcpStep.truncated, true);
  assert.ok(bytes(mcpStep.output) <= TOOL_RESULT_MODEL_MAX_BYTES);
  assert.ok(bytes(mcpStep.output) < 2048);
  const mcpParsed = parseOutput(mcpStep.output);
  assert.equal('structuredContent' in mcpParsed, false);
  assert.deepEqual(mcpParsed.text, []);
  assert.equal(mcpParsed.serverId, 'server');
  assert.match(
    String((mcpParsed.modelView as Record<string, unknown>).notice),
    /Per-run model budget/,
  );

  const browserPayload = {
    mode: 'overview',
    observation: { current: true, canAct: true, capturedAt: 1, expiresAt: 2 },
    tree: [{ id: 'n1', role: 'button', frameId: 'f1', name: 'ok' }],
    frames: [{ frameId: 'f1', url: 'https://a.test', authorized: true, urlTruncated: false }],
    page: { offset: 0, returned: 1, total: 1, nextOffset: null },
    matchedNodes: 1,
    omittedNodes: 0,
    limitations: [],
    note: 'note',
  };
  const browser = {
    type: 'browser',
    action: 'read',
    pageId: 'page-1',
    observationId: 'obs-1',
    outcome: 'completed',
    pages: Array.from({ length: 2000 }, (_, index) => `page-${index}-${'p'.repeat(50)}`),
    content: JSON.stringify(browserPayload),
  };
  const browserStep = reduceToolResultModelView({
    toolName: 'BrowserRead',
    rawResult: browser,
    budget: nearlyFull,
  });
  assert.equal(browserStep.truncated, true);
  assert.ok(bytes(browserStep.output) <= TOOL_RESULT_MODEL_MAX_BYTES);
  const browserParsed = parseOutput(browserStep.output);
  assert.equal('pages' in browserParsed, false);
  assert.equal(browserParsed.pageId, 'page-1');
  assert.match(
    String((browserParsed.modelView as Record<string, unknown>).notice),
    /Per-run model budget/,
  );

  const generic = { type: 'future-tool', count: 2 };
  for (let index = 0; index < 100; index++)
    (generic as Record<string, unknown>)[`field${index}`] = `值${'x'.repeat(400)}`;
  const genericStep = reduceToolResultModelView({
    toolName: 'FutureTool',
    rawResult: generic,
    budget: nearlyFull,
  });
  assert.equal(genericStep.truncated, true);
  assert.ok(bytes(genericStep.output) <= TOOL_RESULT_MODEL_MAX_BYTES);
  const genericParsed = parseOutput(genericStep.output);
  assert.equal(Object.keys(genericParsed).length <= 18, true);
  assert.match(
    String((genericParsed.modelView as Record<string, unknown>).notice),
    /Per-run model budget/,
  );
});

test('non-object results use compact budget envelopes when the run budget is exhausted', () => {
  const small = reduceToolResultModelView({
    toolName: 'RawString',
    rawResult: 'hello',
    budget: { usedBytes: TOOL_RESULT_MODEL_RUN_BUDGET_BYTES - 5 },
  });
  assert.equal(small.truncated, true);
  const smallParsed = parseOutput(small.output);
  assert.equal(smallParsed.type, 'tool-result');
  assert.equal('preview' in smallParsed, false);
  assert.match(
    String((smallParsed.modelView as Record<string, unknown>).notice),
    /Per-run model budget/,
  );
  assert.ok(bytes(small.output) < 2048);

  const large = reduceToolResultModelView({
    toolName: 'RawString',
    rawResult: 'x'.repeat(100000),
    budget: { usedBytes: TOOL_RESULT_MODEL_RUN_BUDGET_BYTES - 1 },
  });
  assert.equal(large.truncated, true);
  const largeParsed = parseOutput(large.output);
  assert.equal('preview' in largeParsed, false);
  assert.match(
    String((largeParsed.modelView as Record<string, unknown>).notice),
    /Per-run model budget/,
  );
  assert.ok(bytes(large.output) < 2048);
});

test('pressure pruning uses normal single-result view threshold and fixed 8 KiB cap', () => {
  const content = Array.from({ length: 600 }, (_, index) => `${index + 1}\t${'x'.repeat(40)}`).join(
    '\n',
  );
  const read = {
    type: 'text',
    filePath: '/a.txt',
    content,
    startLine: 1,
    endLine: 600,
    nextOffset: null,
    truncated: false,
    truncationReason: null,
    isPartialView: false,
    sizeBytes: bytes(content),
    mtimeMs: 1,
    revision: 'a'.repeat(64),
  };
  assert.equal(
    toolResultPressurePrunable({ toolName: 'Read', rawResult: read, executionId: 'exec-read' }),
    true,
  );
  const normal = reduceToolResultModelView({
    toolName: 'Read',
    rawResult: read,
    executionId: 'exec-read',
  });
  assert.ok(bytes(normal.output) > TOOL_RESULT_PRESSURE_PRUNE_THRESHOLD_BYTES);
  const pruned = reduceToolResultModelView({
    toolName: 'Read',
    rawResult: read,
    executionId: 'exec-read',
    pruned: true,
  });
  assert.equal(pruned.truncated, true);
  assert.ok(bytes(pruned.output) <= TOOL_RESULT_PRESSURE_PRUNE_MAX_BYTES);
  const parsed = JSON.parse(pruned.output) as Record<string, unknown>;
  assert.equal(parsed.filePath, '/a.txt');
  assert.equal(parsed.revision, 'a'.repeat(64));
  assert.equal((parsed.modelView as Record<string, unknown>).truncated, true);
  const again = reduceToolResultModelView({
    toolName: 'Read',
    rawResult: read,
    executionId: 'exec-read',
    pruned: true,
  });
  assert.equal(again.output, pruned.output);

  const small = { ...read, content: '1\tok', endLine: 1 };
  assert.equal(
    toolResultPressurePrunable({ toolName: 'Read', rawResult: small, executionId: 'exec-small' }),
    false,
  );
  const skill = {
    type: 'skill',
    name: 'demo',
    content: 's'.repeat(20000),
    references: [],
    scripts: [],
    assets: [],
    truncated: false,
  };
  assert.equal(
    toolResultPressurePrunable({ toolName: 'Skill', rawResult: skill, executionId: 'exec-skill' }),
    false,
  );
  const knowledge = {
    type: 'knowledge',
    tool: 'KnowledgeRead',
    action: 'read',
    runId: 'r',
    summary: 's',
    content: 'k'.repeat(20000),
  };
  assert.equal(
    toolResultPressurePrunable({
      toolName: 'KnowledgeRead',
      rawResult: knowledge,
      executionId: 'exec-knowledge',
    }),
    false,
  );
});

test('projection is deterministic for identical inputs', () => {
  const raw = readResult({ content: linePage(1, 500) });
  assert.equal(
    modelToolResultOutput({ toolName: 'Read', rawResult: raw }),
    modelToolResultOutput({ toolName: 'Read', rawResult: raw }),
  );
});
