import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { createKnowledgeSources } from '../../infrastructure/knowledge/knowledge-sources.ts';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ModelMessage } from 'ai';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ModelAttemptStore } from '../../harness/ports/model-attempt-store.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createKnowledgeTools } from '../../harness/tools/builtin/knowledge.ts';
import { createKnowledgeService } from './knowledge-service.ts';
import { createKnowledgeImporter } from './knowledge-import.ts';
import { createKnowledgeContext } from './knowledge-context.ts';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import { retryModelStream } from '../../backend/models/retrying-model-driver.ts';
import type { KnowledgeToolResult } from '../../shared/contracts/tools/knowledge.ts';

for (const failure of ['正常', '输出前重试', '工具意图后失败'] as const)
  test(
    '无工作区真实运行：同轮建库、导入、证据与发布 / ' + failure,
    { timeout: 20000 },
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-run-'));
      const file = join(directory, '资料.md');
      const text = '# 上下文\n中断后应保留已经完成的工具事实。知识页引用必须能回查原文。';
      await writeFile(file, text);
      const database = await openDatabase({
        databasePath: join(directory, 'state.sqlite'),
        migrationsDirectory: resolve('src/infrastructure/database/migrations'),
      });
      const store = database.store as unknown as KnowledgeStore &
        ConversationStore &
        ModelAttemptStore;
      const service = createKnowledgeService({
        store,
        importer: createKnowledgeImporter({ store, sources: createKnowledgeSources() }),
      });
      const context = createKnowledgeContext(store);
      const permissions = createToolPermissions(
        store,
        createWorkspacePaths(),
        undefined,
        undefined,
        undefined,
        undefined,
        service,
      );
      const done = Promise.withResolvers<void>();
      const events: unknown[] = [];
      let terminal: { status: string; errorCode?: string } | undefined;
      const controller = createRunController({
        store,
        attempts: store,
        emit(event) {
          events.push(event);
          if (event.type === 'run-finished') terminal = event;
        },
        tools: {
          definitions: createKnowledgeTools(service),
          store,
          authorize: (run, execution, signal, pending) =>
            permissions.authorize(run, execution, signal, pending),
          projectMessages: (run, messages) => context.project(run.runId, messages),
          modelAttempt: (run, attemptId, messages) =>
            context.delivered(run.runId, attemptId, messages),
          modelContext: service.modelContext,
          async finished(run) {
            await service.finished(run);
            done.resolve();
          },
        },
      });
      t.after(async () => {
        await controller.dispose();
        database.close();
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      });
      let step = 0;
      let baseId = '';
      let taskId = '';
      let manifestId = '';
      let receiptId = '';
      let citationId = '';
      let range: import('../../shared/contracts/knowledge.ts').KnowledgeRange | undefined;
      const snapshots: readonly ModelMessage[][] = [];
      const model: ModelDriver = {
        toolsSupported: true,
        supportsRequestRetry: true,
        contextWindow: 100000,
        async *stream(input): AsyncIterable<ModelEvent> {
          (snapshots as ModelMessage[][]).push(structuredClone(input.messages) as ModelMessage[]);
          assert.ok(input.tools?.some((tool) => tool.name === 'KnowledgeBase'));
          assert.equal(
            input.tools?.some((tool) => tool.name === 'shell'),
            false,
          );
          const toolMessages = input.messages.filter((message) => message.role === 'tool');
          const previous = toolMessages.at(-1);
          let last: KnowledgeToolResult | undefined;
          if (previous && Array.isArray(previous.content)) {
            const part = previous.content[0];
            assert.ok(part?.type === 'tool-result');
            assert.equal(part.output.type, 'text', JSON.stringify(part.output));
            if (part.output.type === 'text')
              last = JSON.parse(part.output.value) as KnowledgeToolResult;
          }
          let physical = 0;
          yield* retryModelStream({
            input,
            model: {
              providerId: 'fixture',
              providerName: 'fixture',
              modelId: 'fixture',
              modelName: 'fixture',
              protocol: 'test',
            },
            secrets: [],
            async *runAttempt({ capture }): AsyncIterable<ModelEvent> {
              physical++;
              const failAt = step === 6 && physical === 1;
              const temporaryFailure = () => {
                capture.failure = {
                  phase: 'response',
                  category: 'server',
                  retryable: true,
                  providerCode: 'busy',
                  message: null,
                };
              };
              if (failAt && failure === '输出前重试') {
                temporaryFailure();
                yield { type: 'error', code: 'request-failed' };
                return;
              }
              let name = '';
              let args: unknown;
              switch (step) {
                case 0:
                  name = 'KnowledgeBase';
                  args = { action: 'create', operationKey: 'base', name: '上下文资料' };
                  break;
                case 1:
                  baseId = last!.baseId!;
                  name = 'KnowledgeTask';
                  args = { action: 'create', baseId, operationKey: 'task', goal: '整理上下文材料' };
                  break;
                case 2:
                  taskId = last!.taskId!;
                  name = 'KnowledgeImport';
                  args = { action: 'scan', baseId, taskId, operationKey: 'scan', path: file };
                  break;
                case 3:
                  manifestId = (last!.data as { manifest: { manifestId: string } }).manifest
                    .manifestId;
                  name = 'KnowledgeImport';
                  args = { action: 'import', baseId, taskId, manifestId };
                  break;
                case 4:
                  name = 'KnowledgeTask';
                  args = { action: 'plan', baseId, taskId, manifestIds: [manifestId] };
                  break;
                case 5:
                  range = (last!.data as unknown as { ranges: (typeof range)[] }).ranges[0]!;
                  name = 'KnowledgeRead';
                  args = {
                    target: 'source',
                    baseId,
                    taskId,
                    versionId: range.versionId,
                    blockId: range.blockId,
                  };
                  break;
                case 6:
                  receiptId = last!.receiptId!;
                  citationId = last!.citationIds![0]!;
                  name = 'KnowledgeTask';
                  args = {
                    action: 'checkpoint',
                    baseId,
                    taskId,
                    operationKey: 'batch',
                    note: '中断后工具事实需保留；知识页需可回查。',
                    ranges: [range],
                    receiptIds: [receiptId],
                  };
                  break;
                case 7:
                  name = 'KnowledgeWritePage';
                  args = {
                    action: 'stage',
                    baseId,
                    taskId,
                    operationKey: 'page',
                    candidates: [
                      {
                        title: '上下文可靠性',
                        content: `中断后保留工具事实，并提供原文回查。[来源](knowledge:${citationId})`,
                        citationIds: [citationId],
                      },
                    ],
                  };
                  break;
                case 8:
                  assert.equal((last!.data as { status: string }).status, 'published');
                  name = 'KnowledgeTask';
                  args = { action: 'finish', baseId, taskId };
                  break;
                default:
                  assert.equal(
                    (last!.data as { task: { status: string } }).task.status,
                    'completed',
                  );
                  yield { type: 'text-delta', delta: '已完成，来源可回查。' };
              }
              if (name) yield { type: 'tool-call', id: `call_${step}`, name, input: args };
              if (failAt && failure === '工具意图后失败') {
                temporaryFailure();
                yield { type: 'error', code: 'request-failed' };
                return;
              }
              step++;
              yield {
                type: 'finish',
                finishReason: name ? 'tool-calls' : 'stop',
                toolCalls: Boolean(name),
              };
            },
          });
        },
      };
      const run = await controller.start({
        sessionId: 'session',
        createSession: true,
        requestKey: 'knowledge-e2e',
        content: `整理 ${file}`,
        modelRef: 'fixture',
        model,
        conversationMode: 'chat',
        permissionMode: 'full',
        loadHistory: async () => [],
      });
      await done.promise;
      const attempts = await store.listModelAttempts({ sessionId: 'session', runId: run.runId });
      const receipts = (await store.listKnowledgeReceipts({ runId: run.runId })).items;
      assert.equal(receipts.length, 1);
      const db = new DatabaseSync(join(directory, 'state.sqlite'), { readOnly: true });
      try {
        const reads = db
          .prepare("SELECT count(*) n FROM tool_executions WHERE run_id=? AND name='KnowledgeRead'")
          .get(run.runId);
        assert.equal(reads?.n, 1);
        const delivered = db
          .prepare(
            "SELECT a.status FROM knowledge_deliveries d JOIN model_attempts a ON a.attempt_id=d.attempt_id WHERE d.receipt_id=? AND json_extract(d.payload,'$.bodyIncluded')=1 ORDER BY json_extract(a.payload,'$.attempt')",
          )
          .all(receipts[0]!.receiptId);
        assert.deepEqual(
          delivered.map((d) => d.status),
          failure === '正常'
            ? ['succeeded']
            : failure === '输出前重试'
              ? ['failed', 'succeeded']
              : ['failed'],
        );
        if (failure === '工具意图后失败') {
          assert.equal(terminal?.status, 'failed');
          assert.equal(attempts.length, 7);
          assert.equal((await store.listKnowledgeCheckpoints({ taskId })).items.length, 0);
          assert.equal((await store.listKnowledgePages({ baseId })).items.length, 0);
          return;
        }
        assert.equal(snapshots.length, 10);
        assert.equal(attempts.length, failure === '正常' ? 10 : 11);
        assert.equal(new Set(attempts.map((a) => a.stepId)).size, 10);
        assert.equal((await store.listKnowledgeCheckpoints({ taskId })).items.length, 1);
      } finally {
        db.close();
      }

      assert.equal(
        terminal?.status,
        'completed',
        JSON.stringify({
          terminal,
          events: events.filter((event) => (event as { type: string }).type === 'tool-updated'),
        }),
      );
      assert.equal((await store.getKnowledgeTask(taskId))?.status, 'completed');
      assert.equal((await store.listKnowledgePages({ baseId })).items.length, 1);
      const resultsAt = (index: number) =>
        snapshots[index]!.flatMap((message) =>
          message.role === 'tool' && Array.isArray(message.content)
            ? message.content.flatMap((part) =>
                part.type === 'tool-result' && part.output.type === 'text'
                  ? [JSON.parse(part.output.value) as KnowledgeToolResult]
                  : [],
              )
            : [],
        );
      assert.equal(resultsAt(6).find((value) => value.receiptId === receiptId)?.content, text);
      assert.equal(resultsAt(7).find((value) => value.receiptId === receiptId)?.content, undefined);
      assert.equal(resultsAt(7).find((value) => value.receiptId === receiptId)?.archived, true);
      await rm(file);
      const citation = await store.resolveKnowledgeCitation(citationId);
      assert.equal(citation?.quote, text);
      const historical = await context.project('new_run', snapshots[6]!);
      assert.ok(JSON.stringify(historical).includes('正文已归档'));
    },
  );
