import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { createKnowledgeSources } from '../../infrastructure/knowledge/knowledge-sources.ts';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ModelMessage } from 'ai';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ModelAttemptStore } from '../../harness/ports/model-attempt-store.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import type { KnowledgeRange } from '../../shared/contracts/knowledge.ts';
import type { KnowledgeToolResult } from '../../shared/contracts/tools/knowledge.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createKnowledgeTools } from '../../harness/tools/builtin/knowledge.ts';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import { emptyModelResponse } from '../../shared/contracts/model-attempts.ts';
import { createKnowledgeService } from './knowledge-service.ts';
import { createKnowledgeImporter } from './knowledge-import.ts';
import { createKnowledgeContext } from './knowledge-context.ts';

function lastKnowledge(messages: readonly ModelMessage[]): KnowledgeToolResult | undefined {
  const previous = messages.findLast((message) => message.role === 'tool');
  if (!previous || !Array.isArray(previous.content)) return undefined;
  const part = previous.content[0];
  assert.ok(part?.type === 'tool-result');
  assert.equal(part.output.type, 'text', JSON.stringify(part.output));
  return part.output.type === 'text'
    ? (JSON.parse(part.output.value) as KnowledgeToolResult)
    : undefined;
}
interface FixtureData {
  manifest: { manifestId: string };
  task: { status: string; generation: number };
  checkpoints: { items: Array<{ checkpointId: string }> };
  ranges: KnowledgeRange[];
  status: string;
  changeSetId: string;
  revisionIds: string[];
}
function data(result: KnowledgeToolResult | undefined): FixtureData {
  assert.ok(result);
  return result.data as unknown as FixtureData;
}

test(
  '取消真实运行后，新轮从已保存检查点继续发布并完成，不重新读取外部原件',
  { timeout: 30_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-recovery-'));
    const file = join(directory, '恢复资料.md');
    const sourceText = '# 可恢复整理\n已确认的材料笔记跨轮保留，恢复时从受管证据继续发布。';
    const note = '材料确认：保存已接受检查点后，新轮从受管证据恢复，不依赖外部原件。';
    await writeFile(file, sourceText);
    const database = await openDatabase({
      databasePath: join(directory, 'state.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    const store = database.store as unknown as KnowledgeStore &
      ConversationStore &
      ModelAttemptStore;
    const importer = createKnowledgeImporter({ store, sources: createKnowledgeSources() });
    const service = createKnowledgeService({ store, importer });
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
    const completions = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
    const terminals = new Map<string, { status: string; errorCode?: string }>();
    const toolsByRun = new Map<string, string[]>();
    const approvedPathsByRun = new Map<string, string[]>();
    const finished = (runId: string) => {
      let completion = completions.get(runId);
      if (!completion) {
        completion = Promise.withResolvers<void>();
        completions.set(runId, completion);
      }
      return completion;
    };
    const controller = createRunController({
      store,
      attempts: store,
      emit(event) {
        if (event.type === 'run-finished') terminals.set(event.runId, event);
        if (event.type === 'tool-updated' && event.part.tool?.status === 'succeeded') {
          const names = toolsByRun.get(event.runId) ?? [];
          names.push(event.part.tool.name);
          toolsByRun.set(event.runId, names);
        }
      },
      tools: {
        definitions: createKnowledgeTools(service),
        store,
        authorize: async (run, execution, signal, pending) => {
          const scope = await permissions.authorize(run, execution, signal, pending);
          if (scope.knowledgeApprovedPath) {
            const paths = approvedPathsByRun.get(run.runId) ?? [];
            paths.push(scope.knowledgeApprovedPath);
            approvedPathsByRun.set(run.runId, paths);
          }
          return scope;
        },
        projectMessages: (run, messages) => context.project(run.runId, messages),
        modelAttempt: (run, attemptId, messages) =>
          context.delivered(run.runId, attemptId, messages),
        modelContext: service.modelContext,
        async finished(run) {
          await service.finished(run);
          finished(run.runId).resolve();
        },
      },
    });
    t.after(async () => {
      await controller.dispose();
      database.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    const checkpointReady = Promise.withResolvers<void>();
    let baseId = '';
    let taskId = '';
    let manifestId = '';
    let receiptId = '';
    let checkpointId = '';
    let citationId = '';
    let range: KnowledgeRange | undefined;
    let firstStep = 0;
    const provider = {
      providerId: 'fixture',
      providerName: 'fixture',
      modelId: 'fixture',
      modelName: 'fixture',
      protocol: 'test',
    };
    const firstModel: ModelDriver = {
      toolsSupported: true,
      supportsRequestRetry: true,
      contextWindow: 100_000,
      async *stream(input): AsyncIterable<ModelEvent> {
        const last = lastKnowledge(input.messages);
        await input.attemptLifecycle!.beforeAttempt(1, provider);
        let name: string;
        let args: unknown;
        switch (firstStep) {
          case 0:
            name = 'KnowledgeBase';
            args = { action: 'create', operationKey: 'recovery-base', name: '恢复资料库' };
            break;
          case 1:
            baseId = last!.baseId!;
            name = 'KnowledgeTask';
            args = {
              action: 'create',
              baseId,
              operationKey: 'recovery-task',
              goal: '整理资料并验证跨轮恢复',
            };
            break;
          case 2:
            taskId = last!.taskId!;
            name = 'KnowledgeImport';
            args = { action: 'scan', baseId, taskId, operationKey: 'recovery-source', path: file };
            break;
          case 3:
            manifestId = data(last).manifest.manifestId;
            name = 'KnowledgeImport';
            args = { action: 'import', baseId, taskId, manifestId };
            break;
          case 4:
            name = 'KnowledgeTask';
            args = { action: 'plan', baseId, taskId, manifestIds: [manifestId] };
            break;
          case 5:
            range = data(last).ranges[0]!;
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
              operationKey: 'saved-before-cancel',
              note,
              ranges: [range],
              receiptIds: [receiptId],
            };
            break;
          default:
            checkpointId = (last!.data as { checkpointId: string }).checkpointId;
            assert.ok(await store.getKnowledgeCheckpoint(checkpointId));
            assert.equal((await store.listKnowledgePages({ baseId })).items.length, 0);
            checkpointReady.resolve();
            await new Promise<void>((resolve) => {
              if (input.signal.aborted) resolve();
              else input.signal.addEventListener('abort', () => resolve(), { once: true });
            });
            await input.attemptLifecycle!.finishAttempt({
              status: 'cancelled',
              response: emptyModelResponse(),
              failure: null,
            });
            yield { type: 'aborted', reason: 'cancelled' };
            return;
        }
        await input.attemptLifecycle!.commitOutput();
        yield { type: 'tool-call', id: `first_${firstStep}`, name, input: args };
        await input.attemptLifecycle!.finishAttempt({
          status: 'succeeded',
          response: emptyModelResponse(),
          failure: null,
        });
        firstStep++;
        yield { type: 'finish', finishReason: 'tool-calls', toolCalls: true };
      },
    };
    const firstRun = await controller.start({
      sessionId: 'session',
      createSession: true,
      requestKey: 'recovery-first',
      content: `整理 ${file}`,
      modelRef: 'fixture',
      model: firstModel,
      conversationMode: 'chat',
      permissionMode: 'full',
      loadHistory: async () => [],
    });
    await Promise.race([
      checkpointReady.promise,
      finished(firstRun.runId).promise.then(() => {
        throw new Error(
          `first run ended before checkpoint: ${JSON.stringify(terminals.get(firstRun.runId))}`,
        );
      }),
    ]);
    assert.equal(controller.cancel(firstRun.runId), true);
    await finished(firstRun.runId).promise;
    assert.equal(terminals.get(firstRun.runId)?.status, 'cancelled');
    assert.equal((await store.getRun(firstRun.runId))?.status, 'cancelled');
    assert.equal((await store.getKnowledgeTask(taskId))?.status, 'paused');
    assert.equal((await store.getKnowledgeCheckpoint(checkpointId))?.note, note);
    assert.equal((await store.listKnowledgePages({ baseId })).items.length, 0);
    const originalVersionId = range!.versionId;
    await rm(file);
    let secondStep = 0;
    let publishedRevisionIds: string[] = [];
    let recoveredCitationId = '';
    const secondModel: ModelDriver = {
      toolsSupported: true,
      supportsRequestRetry: true,
      contextWindow: 100_000,
      async *stream(input): AsyncIterable<ModelEvent> {
        const last = lastKnowledge(input.messages);
        await input.attemptLifecycle!.beforeAttempt(1, provider);
        let name: string;
        let args: unknown;
        const candidate = () => ({
          title: '跨轮恢复',
          content: `材料笔记跨轮保存，恢复从受管证据继续。[来源](knowledge:${recoveredCitationId})`,
          citationIds: [recoveredCitationId],
        });
        switch (secondStep) {
          case 0:
            assert.ok(
              JSON.stringify(input.messages).includes(taskId),
              'new run guidance discovers the persisted unfinished task',
            );
            name = 'KnowledgeTask';
            args = { action: 'get', baseId, taskId };
            break;
          case 1:
            assert.equal(data(last).task.status, 'paused');
            assert.ok(
              data(last).checkpoints.items.some((point) => point.checkpointId === checkpointId),
            );
            name = 'KnowledgeTask';
            args = { action: 'resume', baseId, taskId };
            break;
          case 2:
            assert.equal((last!.data as { status: string }).status, 'active');
            name = 'KnowledgeRead';
            args = { target: 'checkpoint', baseId, taskId, checkpointId };
            break;
          case 3:
            assert.equal(last!.content, note);
            recoveredCitationId = last!.citationIds![0]!;
            assert.equal(recoveredCitationId, citationId);
            name = 'KnowledgeWritePage';
            args = {
              action: 'stage',
              baseId,
              taskId,
              operationKey: 'recovered-page',
              candidates: [candidate()],
            };
            break;
          case 4:
            assert.equal(data(last).status, 'published');
            publishedRevisionIds = data(last).revisionIds;
            name = 'KnowledgeWritePage';
            args = {
              action: 'stage',
              baseId,
              taskId,
              operationKey: 'recovered-page',
              candidates: [candidate()],
            };
            break;
          case 5:
            assert.equal(data(last).status, 'published');
            assert.deepEqual(
              data(last).revisionIds,
              publishedRevisionIds,
              'retry keeps the same published page revisions',
            );
            name = 'KnowledgeTask';
            args = { action: 'finish', baseId, taskId };
            break;
          default:
            assert.equal(data(last).task.status, 'completed');
            yield { type: 'text-delta', delta: '已从保存的检查点恢复并完成。' };
        }
        await input.attemptLifecycle!.commitOutput();
        if (name) yield { type: 'tool-call', id: `second_${secondStep}`, name, input: args };
        await input.attemptLifecycle!.finishAttempt({
          status: 'succeeded',
          response: emptyModelResponse(),
          failure: null,
        });
        secondStep++;
        yield {
          type: 'finish',
          finishReason: name ? 'tool-calls' : 'stop',
          toolCalls: Boolean(name),
        };
      },
    };
    const secondRun = await controller.start({
      sessionId: 'session',
      requestKey: 'recovery-second',
      content: '继续刚才的知识整理任务',
      modelRef: 'fixture',
      model: secondModel,
      conversationMode: 'chat',
      permissionMode: 'full',
      loadHistory: async () => [],
    });
    await finished(secondRun.runId).promise;
    assert.equal(
      terminals.get(secondRun.runId)?.status,
      'completed',
      JSON.stringify(terminals.get(secondRun.runId)),
    );
    const task = (await store.getKnowledgeTask(taskId))!;
    assert.equal(task.status, 'completed');
    assert.equal(task.generation, 2);
    assert.deepEqual(task.runIds, [firstRun.runId, secondRun.runId]);
    assert.deepEqual(task.versionIds, [originalVersionId]);
    assert.equal((await store.listKnowledgeCheckpoints({ taskId })).items.length, 1);
    assert.equal((await store.listKnowledgePages({ baseId })).items.length, 1);
    assert.equal((await store.resolveKnowledgeCitation(citationId))?.quote, sourceText);
    assert.ok(!(toolsByRun.get(secondRun.runId) ?? []).includes('KnowledgeImport'));
    assert.ok((toolsByRun.get(firstRun.runId) ?? []).includes('KnowledgeImport'));
    assert.ok((toolsByRun.get(secondRun.runId) ?? []).includes('KnowledgeRead'));
    assert.ok((toolsByRun.get(secondRun.runId) ?? []).includes('KnowledgeWritePage'));
    assert.ok(
      (await store.listModelAttempts({ sessionId: 'session', runId: firstRun.runId })).some(
        (attempt) => attempt.status === 'cancelled',
      ),
    );
    assert.ok(
      (await store.listModelAttempts({ sessionId: 'session', runId: secondRun.runId })).every(
        (attempt) => attempt.status === 'succeeded',
      ),
    );
    assert.deepEqual(approvedPathsByRun.get(firstRun.runId), [file, file]);
    assert.deepEqual(approvedPathsByRun.get(secondRun.runId) ?? [], []);
  },
);
