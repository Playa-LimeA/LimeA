import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../bootstrap/model-driver.ts';
import { createRunController, type RunEvent } from '../../harness/index.ts';
import type { RunStore } from '../../harness/ports/run-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

interface WireRequest {
  messages: { role: string; content: string | { text?: string }[] }[];
  tools?: unknown[];
}
type Finished = Extract<RunEvent, { type: 'run-finished' | 'run-unconfirmed' }>;

const systemText = (body: WireRequest) =>
  body.messages
    .filter((message) => message.role === 'system')
    .map((message) =>
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => part.text ?? '').join(''),
    )
    .join('\n');

/** 模型无视未下发的工具，硬回一个读文件调用。 */
function forgedToolCall(): string {
  const frame = (delta: Record<string, unknown>, finishReason: string | null = null) =>
    `data: ${JSON.stringify({
      id: 'local',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local-test',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;
  return (
    frame({ role: 'assistant' }) +
    frame({
      tool_calls: [
        {
          index: 0,
          id: 'call_forged',
          type: 'function',
          function: { name: 'Read', arguments: '{"file_path":"secret.md"}' },
        },
      ],
    }) +
    frame({}, 'tool_calls') +
    'data: [DONE]\n\n'
  );
}

test('真实 Driver 的侧聊变体不下发工具与托管搜索，使用侧聊提示，硬回的工具调用不执行', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-side-chat-driver-'));
  const offering = getOfferingsOfProvider('deepseek').find(
    (record) => record.apiModelId === 'deepseek-v4-pro',
  );
  assert.ok(offering);
  const database = await openDatabase({
    databasePath: join(directory, 'driver.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = Object.fromEntries(
    Object.entries(database.store).map(([name, method]) => [
      name,
      async (...args: unknown[]) => Reflect.apply(method, database.store, args),
    ]),
  ) as unknown as RunStore & ToolStore;
  try {
    const cases = [
      { variant: undefined, reply: protocolStream('chat-completions') },
      { variant: 'side-chat' as const, reply: protocolStream('chat-completions') },
      { variant: 'side-chat' as const, reply: forgedToolCall() },
    ];
    for (const [index, { variant, reply }] of cases.entries()) {
      const requests: WireRequest[] = [];
      const model = await createModelDriver(
        {
          offeringId: offering.id,
          apiKey: 'side-chat-driver-test-only',
          baseURL: 'http://127.0.0.1:8199/custom',
          protocol: 'chat-completions',
          nativeWebSearch: true,
          settings: { maxOutputTokens: 128 },
        },
        undefined,
        {
          fetch: async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return new Response(reply, { headers: { 'content-type': 'text/event-stream' } });
          },
          systemPrompts: {
            zh: '静态系统规则。',
            en: 'Static system rules.',
            output: { zh: '中文输出规则。', en: 'English output rules.' },
            views: { zh: '中文展示规则。', en: 'English presentation rules.' },
          },
        },
        { ...DEFAULT_USER_PROFILE, replyLanguage: 'zh-CN' },
        undefined,
        undefined,
        undefined,
        undefined,
        'work',
        variant,
      );
      const side = variant === 'side-chat';
      assert.equal(model.toolsSupported, !side, `case ${index}`);
      if (side) assert.equal(model.searchPlan?.mode, 'disabled');

      const terminal = Promise.withResolvers<Finished>();
      const controller = createRunController({
        store,
        tools: { definitions: [createReadTool(createFileReader())], store },
        emit: (event) => {
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            terminal.resolve(event);
        },
      });
      const sessionId = `case-${index}`;
      database.store.createSession({ sessionId, title: sessionId });
      try {
        const run = await controller.start({
          sessionId,
          requestKey: sessionId,
          content: '解释一下主对话的结论',
          modelRef: offering.id,
          loadHistory: async () => [],
          model,
          workspaceRoot: directory,
          permissionMode: 'full',
        });
        await terminal.promise;
        assert.equal(requests.length, 1, `case ${index}`);
        const [request] = requests;
        assert.equal(Boolean(request!.tools?.length), !side, `case ${index} 工具定义`);
        const instructions = systemText(request!);
        assert.equal(instructions.includes('侧边对话'), side, `case ${index} 系统提示`);
        if (side) assert.match(instructions, /本轮未开放联网搜索/);
        const stored = database.store.getRun(run.runId);
        if (index === 2) {
          assert.equal(stored?.status, 'failed');
          // 未下发工具时，模型流解码层直接拒收工具输出，调用到不了内核调度。
          assert.equal(stored?.errorCode, 'unexpected-output');
          const parts = database.store.getMessage(run.outputMessageId)?.parts ?? [];
          assert.equal(
            parts.some((part) => part.kind === 'tool'),
            false,
            '硬回的工具调用不落执行记录',
          );
        } else assert.equal(stored?.status, 'completed', `case ${index}`);
      } finally {
        await controller.dispose();
      }
    }
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
