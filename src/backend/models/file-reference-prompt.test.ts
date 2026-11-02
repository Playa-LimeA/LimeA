import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../bootstrap/model-driver.ts';
import { createRunController, type ModelDriver, type RunEvent } from '../../harness/index.ts';
import type { RunStore } from '../../harness/ports/run-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

interface WireMessage {
  role: string;
  content: string | { text?: string }[];
}
interface WireRequest {
  instructions?: string;
  system?: { text?: string }[];
  messages?: WireMessage[];
  input?: WireMessage[];
  tools?: unknown[];
}

function systemText(body: WireRequest): string {
  if (typeof body.instructions === 'string') return body.instructions;
  if (Array.isArray(body.system)) return body.system.map((part) => part.text ?? '').join('');
  return (body.messages ?? body.input ?? [])
    .filter((message) => ['system', 'developer'].includes(message.role))
    .map((message) =>
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => part.text ?? '').join(''),
    )
    .join('\n\n');
}

type StreamInput = Parameters<ModelDriver['stream']>[0];
type Finished = Extract<RunEvent, { type: 'run-finished' | 'run-unconfirmed' }>;

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
  for (const language of ['zh-CN', 'en-US'] as const) {
    test(
      `${protocol} ${language} 文件引用上下文独立于工具开关，未绑定工作区不注入`,
      { timeout: 20_000 },
      async () => {
        const directory = await mkdtemp(join(tmpdir(), 'limea-file-reference-prompt-'));
        const offering = getOfferingsOfProvider('deepseek').find(
          (record) => record.apiModelId === 'deepseek-v4-pro',
        );
        assert.ok(offering);
        const database = await openDatabase({
          databasePath: join(directory, 'prompt.sqlite'),
          migrationsDirectory: resolve('src/infrastructure/database/migrations'),
        });
        const store = Object.fromEntries(
          Object.entries(database.store).map(([name, method]) => [
            name,
            async (...args: unknown[]) => Reflect.apply(method, database.store, args),
          ]),
        ) as unknown as RunStore & ToolStore;
        try {
          for (const mode of [
            'tools-off',
            'tools-unsupported',
            'tools-on',
            'no-workspace',
          ] as const) {
            const requests: WireRequest[] = [];
            const model = await createModelDriver(
              {
                offeringId: offering.id,
                apiKey: 'file-reference-prompt-test-only',
                baseURL: 'http://127.0.0.1:8199/custom',
                protocol,
                settings: { maxOutputTokens: 128 },
                ...(mode === 'tools-unsupported'
                  ? { userDisabled: ['tools.calling'] as const }
                  : {}),
              },
              undefined,
              {
                fetch: async (_url, init) => {
                  requests.push(JSON.parse(String(init?.body)));
                  return new Response(protocolStream(protocol), {
                    headers: { 'content-type': 'text/event-stream' },
                  });
                },
                systemPrompts: {
                  zh: '静态系统规则。',
                  en: 'Static system rules.',
                  output: { zh: '中文输出规则。', en: 'English output rules.' },
                  views: { zh: '中文展示规则。', en: 'English presentation rules.' },
                },
              },
              { ...DEFAULT_USER_PROFILE, replyLanguage: language },
            );
            const inputs: StreamInput[] = [];
            const observedModel: ModelDriver = {
              ...model,
              async *stream(input) {
                inputs.push(input);
                yield* model.stream(input);
              },
            };
            const terminal = Promise.withResolvers<Finished>();
            const controller = createRunController({
              store,
              ...(mode !== 'tools-off'
                ? {
                    tools: {
                      definitions: [createReadTool(createFileReader())],
                      store,
                    },
                  }
                : {}),
              emit: (event) => {
                if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
                  terminal.resolve(event);
              },
            });
            const hasWorkspace = mode !== 'no-workspace';
            const expectedTools = mode === 'tools-on';
            const sessionId = `${protocol}-${language}-${mode}`;
            database.store.createSession({ sessionId, title: mode });
            try {
              const run = await controller.start({
                sessionId,
                requestKey: sessionId,
                content: language === 'zh-CN' ? '说明已有结果' : 'Explain the available results',
                modelRef: offering.id,
                loadHistory: async () => [],
                model: observedModel,
                ...(hasWorkspace
                  ? { workspaceRoot: directory, permissionMode: 'request' as const }
                  : {}),
              });
              const finished = await terminal.promise;
              assert.equal(finished.type, 'run-finished', mode);
              if (finished.type === 'run-finished')
                assert.equal(finished.status, 'completed', mode);
              assert.equal(database.store.getRun(run.runId)?.status, 'completed');
              assert.equal(inputs.length, 1, mode);
              assert.equal(inputs[0].workspaceRoot, hasWorkspace ? directory : undefined, mode);
              assert.equal(Boolean(inputs[0].tools?.length), expectedTools, mode);
              assert.equal(inputs[0].allowToolCalls, expectedTools ? true : undefined, mode);
              assert.equal(requests.length, 1, mode);
              assert.equal(Boolean(requests[0].tools?.length), expectedTools, mode);
              const instructions = systemText(requests[0]);
              assert.equal(
                instructions.includes('relative-path#L42-L60'),
                language === 'en-US' && hasWorkspace,
              );
              assert.equal(
                instructions.includes('相对路径#L42-L60'),
                language === 'zh-CN' && hasWorkspace,
              );
              if (hasWorkspace) {
                assert.ok(instructions.includes(JSON.stringify(directory)), mode);
                if (language === 'zh-CN') {
                  assert.match(instructions, /只能引用已有实际读取或搜索结果确认的位置/);
                  assert.match(instructions, /不表示你已经读取了文件或获得工具权限/);
                } else {
                  assert.match(
                    instructions,
                    /Cite locations only when confirmed by actual read or search results/,
                  );
                  assert.match(
                    instructions,
                    /does not mean you have read files or gained tool access/,
                  );
                }
              } else {
                assert.equal(instructions.includes('文件引用规则'), false);
                assert.equal(instructions.includes('File reference rules'), false);
                assert.equal(instructions.includes(directory), false);
              }
            } finally {
              await controller.dispose();
            }
          }
        } finally {
          database.close();
          assert.ok(
            resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-file-reference-prompt-'))),
          );
          await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
      },
    );
  }
}
