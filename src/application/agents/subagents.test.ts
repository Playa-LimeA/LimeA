import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { z } from 'zod';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createAgentService } from './agent-service.ts';
import { createChatService } from '../conversations/chat-service.ts';
import type { ModelMessage } from 'ai';
import { createAgentWriteGate } from './write-gate.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type {
  AgentTask,
  AgentPresetInput,
  SubagentSettings,
} from '../../shared/contracts/subagents.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { SubagentStore } from '../ports/subagent-store.ts';
import { DEFAULT_SUBAGENT_SETTINGS } from '../../shared/contracts/subagents.ts';
import { DatabaseSync } from 'node:sqlite';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-agents-'));
  const config = {
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  };
  const db = await openDatabase(config);
  const store = Object.fromEntries(
    Object.entries(db.store).map(([key, fn]) => [
      key,
      async (...args: unknown[]) => (fn as (...args: unknown[]) => unknown)(...args),
    ]),
  ) as unknown as ConversationStore & SubagentStore;
  const root = db.store.createSession({
    sessionId: 'root',
    title: 'root',
    conversationMode: 'work',
  });
  return {
    db,
    store,
    root,
    config,
    async close() {
      db.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
const startInput = (sessionId = 'root', runId = 'parent') => ({
  sessionId,
  runId,
  requestKey: runId,
  inputMessageId: `${runId}-in`,
  outputMessageId: `${runId}-out`,
  content: 'task',
  modelRef: 'test',
  conversationMode: 'work' as const,
});
function task(id: string): AgentTask {
  return {
    taskId: id,
    agentId: `agent-${id}`,
    rootSessionId: 'root',
    childSessionId: `child-${id}`,
    parentRunId: 'parent',
    childRunId: null,
    executionId: id,
    title: id,
    task: 'Find evidence',
    preset: DEFAULT_SUBAGENT_SETTINGS.presets[0]!,
    modelId: 'test',
    status: 'queued',
    stopRequested: false,
    createdAt: Date.now(),
    finishedAt: null,
    result: null,
    errorCode: null,
  };
}

const customPresetInput = (): AgentPresetInput => ({
  name: '文案校对',
  description: '检查文案中的拼写和表达问题',
  instructions: 'PRIVATE_CHILD_INSTRUCTIONS：逐项列出原句、问题和修改建议。',
  modelId: null,
  reasoningLevel: null,
  tools: ['Read'],
});

test('自定义预设创建、单项修改与删除保留其他设置，内置预设和重复名称受保护', async () => {
  const f = await fixture();
  try {
    const created = await f.store.changeSubagentSettings({
      action: 'create-preset',
      preset: customPresetInput(),
    });
    const custom = created.presets.at(-1)!;
    assert.match(custom.id, /^custom_[0-9a-f-]{36}$/);
    assert.equal(created.presets.length, 4);
    await assert.rejects(
      f.store.changeSubagentSettings({ action: 'create-preset', preset: customPresetInput() }),
      /名称已存在/,
    );
    await assert.rejects(
      f.store.changeSubagentSettings({ action: 'delete-preset', presetId: 'explore' }),
      /内置预设不能删除/,
    );
    await f.store.changeSubagentSettings({ action: 'configure', settings: { concurrency: 5 } });
    const changed = await f.store.changeSubagentSettings({
      action: 'update-preset',
      presetId: custom.id,
      preset: {
        ...customPresetInput(),
        name: '专业校对',
        modelId: JSON.stringify({ profileId: 'custom', offeringId: 'custom-model' }),
        reasoningLevel: 'high',
      },
    });
    assert.equal(changed.concurrency, 5);
    assert.equal(changed.presets.at(-1)?.id, custom.id);
    assert.deepEqual(changed.presets.slice(0, 3), created.presets.slice(0, 3));
    const deleted = await f.store.changeSubagentSettings({
      action: 'delete-preset',
      presetId: custom.id,
    });
    assert.equal(deleted.presets.length, 3);
    assert.equal(deleted.concurrency, 5);
    await assert.rejects(
      f.store.changeSubagentSettings({
        action: 'update-preset',
        presetId: custom.id,
        preset: customPresetInput(),
      }),
      /已删除/,
    );
    assert.deepEqual(
      await f.store.changeSubagentSettings({ action: 'delete-preset', presetId: custom.id }),
      deleted,
    );
  } finally {
    await f.close();
  }
});

test('自定义预设目录只暴露摘要，委派固化配置，删除后保留活跃任务与历史并拒绝续接', async () => {
  const f = await fixture();
  const failures: Error[] = [];
  const agents = createAgentService({
    store: f.store,
    cancelRun: () => true,
    onFailure: (error) => failures.push(error),
  });
  const signal = new AbortController();
  try {
    const settings = (await agents.request({
      action: 'create-preset',
      preset: customPresetInput(),
    })) as SubagentSettings;
    const custom = settings.presets.at(-1)!;
    const root = f.db.store.beginRun(startInput());
    agents.registerParent(root, async (task) => {
      const run = f.db.store.beginRun({
        ...startInput(task.childSessionId, `run-${task.taskId}`),
        agentTaskId: task.taskId,
      });
      await agents.bind(task, run);
      await agents.coordination.started(run, signal.signal);
      return run;
    });
    await agents.coordination.started(root, signal.signal);
    const catalog = JSON.stringify(await agents.coordination.context!(root));
    assert.ok(catalog.includes(custom.id) && catalog.includes(custom.description));
    assert.equal(catalog.includes('PRIVATE_CHILD_INSTRUCTIONS'), false);
    const scope = {
      runId: root.runId,
      workspaceRoot: resolve('.'),
      signal: signal.signal,
      executionId: 'custom-task',
    };
    const tool = (name: string) => agents.tools.find((tool) => tool.name === name)!;
    await tool('SpawnAgent').execute(
      { title: '检查文案', task: '校对示例', presetId: custom.id },
      scope,
    );
    await eventually(() =>
      Boolean(f.db.store.listAgentTasks({ parentRunId: root.runId })[0]?.childRunId),
    );
    const original = f.db.store.listAgentTasks({ parentRunId: root.runId })[0]!;
    const childRun = f.db.store.getRun(original.childRunId!)!;
    assert.deepEqual(original.preset, custom);
    assert.equal(agents.coordination.permits(childRun, 'Read'), true);
    assert.equal(agents.coordination.permits(childRun, 'Write'), false);
    assert.deepEqual(await agents.coordination.context!(childRun), []);
    await agents.request({
      action: 'update-preset',
      presetId: custom.id,
      preset: { ...customPresetInput(), name: '新名称', tools: ['Read', 'Write'] },
    });
    assert.deepEqual(f.db.store.getAgentTask({ taskId: original.taskId })!.preset, custom);
    assert.equal(agents.coordination.permits(childRun, 'Write'), false);
    await agents.request({ action: 'delete-preset', presetId: custom.id });
    assert.equal(f.db.store.getAgentTask({ taskId: original.taskId })!.status, 'running');
    assert.equal(
      JSON.stringify(await agents.coordination.context!(root)).includes(custom.id),
      false,
    );
    await tool('SendAgent').execute(
      { agentId: original.agentId, message: '继续当前已接纳的任务' },
      { ...scope, executionId: 'active-send' },
    );
    f.db.store.finishRun({
      runId: childRun.runId,
      revision: 1,
      status: 'completed',
      content: '校对完成',
    });
    await agents.finished(f.db.store.getRun(childRun.runId)!);
    await assert.rejects(
      tool('SendAgent').execute(
        { agentId: original.agentId, message: '创建新的后续任务' },
        { ...scope, executionId: 'deleted-followup' },
      ),
      /预设不存在或已删除/,
    );
    await assert.rejects(
      tool('SpawnAgent').execute(
        { title: '再次校对', task: '校对', presetId: custom.id },
        { ...scope, executionId: 'deleted-spawn' },
      ),
      /预设不存在或已删除/,
    );
    assert.equal(f.db.store.getAgentTask({ taskId: original.taskId })!.result, '校对完成');
    await tool('GetAgent').execute({ taskId: original.taskId }, scope);
    assert.deepEqual(failures, [], 'missing presets are domain errors, not fatal storage failures');
    await agents.dispose();
  } finally {
    await f.close();
  }
});

test('预设在准备模型期间被删除时，持久任务准入再次核对并拒绝启动', async () => {
  const f = await fixture();
  const failures: Error[] = [];
  const agents = createAgentService({
    store: f.store,
    cancelRun: () => true,
    onFailure: (error) => failures.push(error),
  });
  try {
    const settings = await f.store.changeSubagentSettings({
      action: 'create-preset',
      preset: customPresetInput(),
    });
    const custom = settings.presets.at(-1)!;
    const root = f.db.store.beginRun(startInput());
    agents.registerParent(
      root,
      async () => {
        throw new Error('must not launch deleted preset');
      },
      async (task) => {
        await f.store.changeSubagentSettings({ action: 'delete-preset', presetId: custom.id });
        return task;
      },
    );
    const signal = new AbortController().signal;
    await agents.coordination.started(root, signal);
    await assert.rejects(
      agents.tools
        .find((tool) => tool.name === 'SpawnAgent')!
        .execute(
          { title: '创建竞态', task: '不应开始', presetId: custom.id },
          { runId: root.runId, workspaceRoot: resolve('.'), signal, executionId: 'race' },
        ),
      /预设不存在或已删除/,
    );
    assert.equal(f.db.store.listAgentTasks({ parentRunId: root.runId }).length, 0);
    assert.deepEqual(failures, []);
    await agents.dispose();
  } finally {
    await f.close();
  }
});

test('补充要求的回执跨子任务完成与后续任务去重，参数改变明确拒绝', async () => {
  const f = await fixture();
  const agents = createAgentService({ store: f.store, cancelRun: () => false });
  try {
    const root = f.db.store.beginRun(startInput());
    agents.registerParent(root, async () => {
      throw new Error('retry must not launch');
    });
    const first = f.db.store.createAgentTask(task('first'));
    const child = f.db.store.beginRun({
      ...startInput(first.childSessionId, 'child'),
      agentTaskId: first.taskId,
    });
    f.db.store.addAgentEvent({
      runId: child.runId,
      taskId: first.taskId,
      kind: 'steer',
      text: 'check again',
      requestKey: 'same-send',
      notifyParent: true,
    });
    f.db.store.finishRun({
      runId: child.runId,
      revision: 1,
      status: 'completed',
      content: 'checked',
    });
    f.db.store.finishAgentTask({ taskId: first.taskId, status: 'completed', result: 'checked' });
    const second = f.db.store.createAgentTask({
      ...task('second'),
      agentId: first.agentId,
      childSessionId: first.childSessionId,
      task: 'next check',
      executionId: 'new-send',
    });
    const retry = {
      action: 'send' as const,
      sessionId: 'root',
      agentId: first.agentId,
      message: 'check again',
      requestKey: 'same-send',
    };
    assert.equal(((await agents.request(retry)) as AgentTask).taskId, first.taskId);
    assert.equal(
      (
        (await agents.request({
          ...retry,
          message: 'next check',
          requestKey: 'new-send',
        })) as AgentTask
      ).taskId,
      second.taskId,
    );
    await assert.rejects(agents.request({ ...retry, message: 'changed' }), /参数不一致/);
    assert.equal(f.db.store.listAgentTasks({ rootSessionId: 'root' }).length, 2);
    assert.equal(f.db.store.readAgentEvents({ runId: child.runId }).length, 1);
  } finally {
    await f.close();
  }
});

test('并发追加到已完成子代理只创建一个后续任务，其余要求进入收件箱且可重试', async () => {
  const f = await fixture();
  const failures: Error[] = [];
  const prepared = new Set<string>();
  const barrier = Promise.withResolvers<void>();
  const agents = createAgentService({
    store: f.store,
    cancelRun: () => false,
    onFailure: (error) => failures.push(error),
  });
  const signal = new AbortController().signal;
  try {
    const root = f.db.store.beginRun(startInput());
    const first = f.db.store.createAgentTask(task('first'));
    f.db.store.finishAgentTask({ taskId: first.taskId, status: 'completed', result: 'done' });
    agents.registerParent(
      root,
      async (task) => {
        prepared.delete(task.taskId);
        const child = f.db.store.beginRun({
          ...startInput(task.childSessionId, 'followup-child'),
          agentTaskId: task.taskId,
        });
        await agents.bind(task, child);
        return child;
      },
      async (task) => {
        prepared.add(task.taskId);
        if (prepared.size === 2) barrier.resolve();
        await barrier.promise;
        return task;
      },
      (task) => {
        prepared.delete(task.taskId);
      },
    );
    await agents.coordination.started(root, signal);
    const send = agents.tools.find((tool) => tool.name === 'SendAgent')!;
    const firstSend = { agentId: first.agentId, message: 'check source' };
    const secondSend = {
      action: 'send' as const,
      sessionId: 'root',
      agentId: first.agentId,
      message: 'also check cancellation',
      requestKey: 'second-send',
    };
    const [toolResult, uiResult] = await Promise.all([
      send.execute(firstSend, {
        runId: root.runId,
        executionId: 'first-send',
        workspaceRoot: '',
        signal,
      }),
      agents.request(secondSend),
    ]);
    assert.equal(toolResult.type, 'subagents');
    const next = uiResult as AgentTask;
    assert.equal(toolResult.type === 'subagents' && toolResult.tasks[0]?.taskId, next.taskId);
    assert.equal(f.db.store.listAgentTasks({ rootSessionId: 'root' }).length, 2);
    await eventually(() => Boolean(f.db.store.getAgentTask({ taskId: next.taskId })?.childRunId));
    const saved = f.db.store.getAgentTask({ taskId: next.taskId })!;
    const instructions = f.db.store.pendingAgentEvents(saved.childSessionId);
    assert.equal(instructions.length, 1);
    assert.deepEqual(
      [saved.task, instructions[0]!.text].sort(),
      [firstSend.message, secondSend.message].sort(),
    );
    await send.execute(firstSend, {
      runId: root.runId,
      executionId: 'first-send',
      workspaceRoot: '',
      signal,
    });
    await agents.request(secondSend);
    assert.equal(f.db.store.pendingAgentEvents(saved.childSessionId).length, 1);
    assert.equal(
      f.db.store
        .readAgentEvents({ runId: root.runId })
        .filter((e) => e.kind === 'steer' && !e.taskId).length,
      1,
    );
    assert.equal(prepared.size, 0);
    assert.deepEqual(failures, []);
    const child = f.db.store.finishRun({
      runId: saved.childRunId!,
      status: 'completed',
      revision: 1,
      content: 'done',
    });
    await agents.finished(child);
    await agents.dispose();
  } finally {
    await f.close();
  }
});

test('整轮停止原子关闭新委派、取消排队并保留在途任务的停止意图', async () => {
  const f = await fixture();
  try {
    f.db.store.beginRun(startInput());
    const running = f.db.store.createAgentTask(task('running'));
    f.db.store.beginRun({
      ...startInput(running.childSessionId, 'running-child'),
      agentTaskId: running.taskId,
    });
    f.db.store.createAgentTask(task('queued'));
    const stopped = f.db.store.cancelAgentChildren('parent');
    assert.equal(
      stopped.every((t) => t.stopRequested),
      true,
    );
    assert.equal(stopped.find((t) => t.taskId === 'running')?.status, 'running');
    assert.equal(stopped.find((t) => t.taskId === 'queued')?.status, 'cancelled');
    assert.throws(() => f.db.store.createAgentTask(task('late')), /父运行正在结束/);
    assert.throws(
      () =>
        f.db.store.beginRun({ ...startInput('child-queued', 'late-run'), agentTaskId: 'queued' }),
      /已停止/,
    );
    f.db.store.cancelAgentChildren('parent');
    assert.equal(
      f.db.store.readAgentEvents({ runId: 'parent' }).filter((e) => e.taskId === 'queued').length,
      1,
    );
  } finally {
    await f.close();
  }
});
async function eventually(check: () => boolean | Promise<boolean>) {
  for (let n = 0; n < 300; n++) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail('condition did not settle');
}

test('子任务准入、去重、隔离分页、关闭收件箱与重启核对', async () => {
  const f = await fixture();
  let reopened: Awaited<ReturnType<typeof openDatabase>> | undefined;
  try {
    f.db.store.beginRun(startInput());
    const one = f.db.store.createAgentTask(task('one'));
    assert.deepEqual(f.db.store.createAgentTask({ ...one, taskId: 'duplicate' }), one);
    assert.throws(() => f.db.store.createAgentTask({ ...one, task: 'changed' }), /参数不一致/);
    assert.deepEqual(
      f.db.store.listSessions({ limit: 1 }).items.map((s) => s.sessionId),
      ['root'],
    );
    const child = f.db.store.beginRun({
      ...startInput(one.childSessionId, 'child-run'),
      agentTaskId: one.taskId,
    });
    assert.equal(f.db.store.getAgentTask({ taskId: 'one' })?.childRunId, child.runId);
    assert.throws(
      () =>
        f.db.store.createAgentTask({
          ...task('nested'),
          rootSessionId: child.sessionId,
          parentRunId: child.runId,
        }),
      /不允许/,
    );
    const event = f.db.store.addAgentEvent({
      runId: child.runId,
      kind: 'steer',
      text: 'check cancellation',
      requestKey: 'steer',
    });
    f.db.store.stageAgentEvents({
      runId: child.runId,
      stepId: 'failed-step',
      eventIds: [event.eventId],
    });
    assert.equal(f.db.store.closeAgentInbox(child.runId), false);
    assert.equal(f.db.store.readAgentEvents({ runId: child.runId, pending: true }).length, 1);
    f.db.store.acknowledgeAgentEvents('failed-step');
    assert.equal(f.db.store.closeAgentInbox(child.runId), true);
    assert.throws(
      () =>
        f.db.store.addAgentEvent({
          runId: child.runId,
          kind: 'steer',
          text: 'too late',
          requestKey: 'late',
        }),
      /正在结束/,
    );
    // Persisted terminal result, lost delivery callback: recover the result, not a replay.
    f.db.store.finishRun({
      runId: child.runId,
      revision: 1,
      status: 'completed',
      content: 'verified evidence',
    });
    const queued = f.db.store.createAgentTask(task('queued'));
    f.db.store.cancelAgentTask(queued.taskId);
    assert.throws(
      () =>
        f.db.store.beginRun({
          ...startInput(queued.childSessionId, 'cancelled-run'),
          agentTaskId: queued.taskId,
        }),
      /已停止/,
    );
    f.db.close();
    reopened = await openDatabase(f.config);
    assert.equal(reopened.store.getAgentTask({ taskId: 'one' })?.status, 'completed');
    assert.equal(reopened.store.getAgentTask({ taskId: 'one' })?.result, 'verified evidence');
    assert.equal(
      reopened.store.readAgentEvents({ runId: 'parent' }).filter((e) => e.taskId === 'one').length,
      1,
    );
    reopened.close();
    reopened = undefined;
  } finally {
    if (reopened) reopened.close();
    await f.close();
  }
});

test(
  '异步委派、事件挂起、用户追加与子任务结果合流，不产生空转模型请求',
  { timeout: 10000 },
  async () => {
    const f = await fixture();
    const release = Promise.withResolvers<void>();
    let rootCalls = 0;
    let childCalls = 0;
    let observed = '';
    const longTask = '调查证据'.repeat(3000);
    const longContext = '核对背景'.repeat(3000);
    let fatal: Error | undefined;
    const agents = createAgentService({
      store: f.store,
      cancelRun: (id) => runs.cancel(id),
      onFailure: (e) => {
        fatal = e;
      },
    });
    const child: ModelDriver = {
      toolsSupported: true,
      async *stream({ signal, tools }) {
        childCalls++;
        assert.equal(tools?.some((t) => t.name === 'SpawnAgent') ?? false, false);
        await Promise.race([
          release.promise,
          new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true })),
        ]);
        if (signal.aborted) {
          yield { type: 'aborted', reason: 'cancelled' };
          return;
        }
        yield { type: 'text-delta', delta: 'evidence found' };
        yield { type: 'finish' };
      },
    };
    const parent: ModelDriver = {
      toolsSupported: true,
      async *stream({ messages }) {
        rootCalls++;
        observed = JSON.stringify(messages);
        if (rootCalls === 1) {
          yield {
            type: 'tool-call',
            id: 'spawn-one',
            name: 'SpawnAgent',
            input: { title: 'Inspect', task: longTask, context: longContext, presetId: 'explore' },
          };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        yield { type: 'text-delta', delta: rootCalls === 2 ? 'I will wait' : 'Combined report' };
        yield { type: 'finish' };
      },
    };
    const runs = createRunController({
      store: f.store,
      coordination: agents.coordination,
      tools: { definitions: agents.tools, store: f.store, finished: agents.finished },
      emit: () => {},
    });
    try {
      const root = await runs.start({
        sessionId: 'root',
        requestKey: 'root-request',
        content: 'inspect',
        modelRef: 'test',
        workspaceRoot: resolve('.'),
        model: parent,
        loadHistory: async () => [],
        admitted: async (run) => {
          agents.registerParent(run, async (task) =>
            runs.start({
              agentTaskId: task.taskId,
              sessionId: task.childSessionId,
              requestKey: task.taskId,
              content: task.task,
              modelRef: 'test',
              workspaceRoot: resolve('.'),
              model: child,
              loadHistory: async () => [],
              admitted: (run) => agents.bind(task, run),
            }),
          );
        },
      });
      await eventually(() => f.db.store.isAgentWaiting(root.runId));
      assert.equal(rootCalls, 2);
      assert.equal(childCalls, 1);
      assert.equal(
        f.db.store.listAgentTasks({ parentRunId: root.runId })[0]?.task,
        `${longTask}\n\n${longContext}`,
      );
      await delay(120);
      assert.equal(rootCalls, 2);
      await agents.request({
        action: 'steer',
        sessionId: 'root',
        message: 'Also report risks',
        requestKey: 'steer-root',
      });
      await eventually(() => rootCalls === 3);
      assert.match(observed, /Also report risks/);
      release.resolve();
      await eventually(() => f.db.store.getRun(root.runId)?.status === 'completed');
      assert.equal(rootCalls, 4);
      assert.match(observed, /evidence found/);
      assert.equal(fatal, undefined);
      const tasks = f.db.store.listAgentTasks({ rootSessionId: 'root' });
      assert.equal(tasks[0]?.status, 'completed');
      assert.equal(f.db.store.readAgentEvents({ runId: root.runId, pending: true }).length, 0);
    } finally {
      release.resolve();
      await runs.dispose();
      await f.close();
    }
  },
);

for (const status of ['completed', 'cancelled', 'failed'] as const) {
  test(`已消费的追加要求在 ${status} 后按实际先后位置进入下一轮历史`, async () => {
    const f = await fixture();
    const agents = createAgentService({ store: f.store, cancelRun: () => false });
    const runs = createRunController({ store: f.store, emit: () => {} });
    let history: readonly ModelMessage[] = [];
    const chat = createChatService({
      conversations: f.store,
      runs,
      runtimeHistory: agents.history,
      createModelDriver: () => ({
        async *stream(input) {
          history = input.messages;
          yield { type: 'text-delta', delta: 'continued' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      }),
    });
    try {
      const prior = f.db.store.beginRun(startInput());
      const event = f.db.store.addAgentEvent({
        runId: prior.runId,
        kind: 'steer',
        text: 'preserve config.json',
        requestKey: 'instruction',
      });
      f.db.store.stageAgentEvents({
        runId: prior.runId,
        stepId: 'consumed',
        eventIds: [event.eventId],
        beforePartOrdinal: 1,
      });
      f.db.store.acknowledgeAgentEvents('consumed');
      f.db.store.finishRun({
        runId: prior.runId,
        revision: 1,
        status,
        parts: ['before instruction', 'after instruction', 'unfinished text'].map(
          (text, ordinal) => ({
            partId: `p${ordinal}`,
            ordinal,
            kind: 'text',
            text,
            state: ordinal === 2 && status !== 'completed' ? 'cancelled' : 'complete',
            startedAt: Date.now(),
            endedAt: Date.now(),
          }),
        ),
      });
      assert.equal(f.db.store.pendingAgentEvents('root').length, 0);
      const next = await chat.startRun(
        { sessionId: 'root', requestKey: 'next', content: 'continue' },
        { offeringId: 'test/model', apiKey: 'local-test' },
      );
      await eventually(() => f.db.store.getRun(next.run.runId)?.status === 'completed');
      const texts = history.map((m) =>
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      );
      const before = texts.findIndex((s) => s === 'before instruction');
      const instruction = texts.findIndex((s) => s.includes('preserve config.json'));
      const after = texts.findIndex((s) => s.startsWith('after instruction'));
      assert.ok(before >= 0 && before < instruction && instruction < after, JSON.stringify(texts));
      assert.equal(texts.filter((s) => s.includes('preserve config.json')).length, 1);
      const unfinished = texts.findIndex((s) => s.includes('unfinished text'));
      assert.ok(unfinished >= after);
      if (status !== 'completed')
        assert.match(texts[unfinished + 1]!, /assistant text is unfinished/);
      assert.equal(
        texts.some((s) => s.includes('run was interrupted')),
        status !== 'completed',
      );
    } finally {
      await chat.dispose();
      await runs.dispose();
      await f.close();
    }
  });
}

test('已消费的中断要求进入摘要，未消费要求留在收件箱，压缩仍使用完整回复边界', async () => {
  const f = await fixture();
  const agents = createAgentService({ store: f.store, cancelRun: () => false });
  const runs = createRunController({
    store: f.store,
    emit: () => {},
    readModelPreferences: async () => ({
      timeoutMs: 60_000,
      retryCount: 0,
      contextCompactionMode: 'standard',
      contextCompactionKeepTurns: 1,
    }),
  });
  const summaries: string[] = [];
  const chat = createChatService({
    conversations: f.store,
    runs,
    runtimeHistory: agents.history,
    createModelDriver: () => ({
      contextWindow: 2048,
      maxOutputTokens: 128,
      async *stream(input) {
        if (input.contextSummary) summaries.push(JSON.stringify(input.messages));
        yield {
          type: 'text-delta',
          delta: input.contextSummary
            ? 'Keep config.json. Earlier run was interrupted.'
            : 'continued',
        };
        yield { type: 'finish', finishReason: 'stop' };
      },
    }),
  });
  try {
    const prior = f.db.store.beginRun(startInput());
    const event = f.db.store.addAgentEvent({
      runId: prior.runId,
      kind: 'steer',
      text: 'preserve config.json',
      requestKey: 'consumed',
    });
    f.db.store.stageAgentEvents({
      runId: prior.runId,
      stepId: 'consumed',
      eventIds: [event.eventId],
      beforePartOrdinal: 0,
    });
    f.db.store.acknowledgeAgentEvents('consumed');
    f.db.store.addAgentEvent({
      runId: prior.runId,
      kind: 'steer',
      text: 'unconsumed instruction',
      requestKey: 'pending',
    });
    f.db.store.finishRun({ runId: prior.runId, revision: 1, status: 'cancelled', content: '' });
    for (const id of ['second', 'third']) {
      const run = f.db.store.beginRun({
        ...startInput('root', id),
        content: 'history '.repeat(id === 'second' ? 1000 : 1),
      });
      f.db.store.finishRun({
        runId: run.runId,
        revision: 1,
        status: 'completed',
        content: 'confirmed reply',
      });
    }
    const oldest = f.db.store.listOldestMessages({
      sessionId: 'root',
      afterSequence: 0,
      beforeSequence: 7,
      limit: 100,
      includeInterrupted: true,
    });
    assert.equal(
      oldest.some((m) => m.messageId === prior.outputMessageId),
      true,
    );
    const next = await chat.startRun(
      { sessionId: 'root', requestKey: 'next', content: 'continue' },
      { offeringId: 'test/model', apiKey: 'local-test' },
    );
    await eventually(() => f.db.store.getRun(next.run.runId)?.finishedAt != null);
    const finished = f.db.store.getRun(next.run.runId);
    assert.equal(finished?.status, 'completed', finished?.errorCode ?? '后续运行应成功完成');
    assert.ok(summaries.join('').includes('preserve config.json'));
    assert.ok(!summaries.join('').includes('unconsumed instruction'));
    assert.equal(f.db.store.getContextCompaction('root')?.throughSequence, 4);
    assert.deepEqual(
      f.db.store.pendingAgentEvents('root').map((e) => e.text),
      ['unconsumed instruction'],
    );
  } finally {
    await chat.dispose();
    await runs.dispose();
    await f.close();
  }
});

test('写执行权串行，取消等待者不占用后续执行权', async () => {
  const gate = createAgentWriteGate();
  const a = new AbortController();
  const b = new AbortController();
  const release = await gate.acquire(a.signal);
  let entered = false;
  const waiting = gate.acquire(b.signal).then((r) => {
    entered = true;
    return r;
  });
  await delay(10);
  assert.equal(entered, false);
  b.abort();
  await assert.rejects(waiting);
  release();
  const next = await gate.acquire(a.signal);
  next();
  next();
});

test('全局并发为只读任务保留名额；WaitAgents 游标与停止不会触发额外模型请求', async () => {
  const f = await fixture();
  const started: string[] = [];
  const signal = new AbortController();
  const agents = createAgentService({
    store: f.store,
    cancelRun: () => true,
  });
  try {
    const root = f.db.store.beginRun(startInput());
    agents.registerParent(root, async (t) => {
      started.push(t.title);
      const run = f.db.store.beginRun({
        ...startInput(t.childSessionId, `run-${t.taskId}`),
        agentTaskId: t.taskId,
      });
      await agents.bind(t, run);
      await agents.coordination.started(run, signal.signal);
      return run;
    });
    await agents.coordination.started(root, signal.signal);
    const tool = (name: string) => agents.tools.find((t) => t.name === name)!;
    const scope = {
      runId: root.runId,
      workspaceRoot: resolve('.'),
      signal: signal.signal,
      executionId: 'write-1',
    };
    for (const [key, presetId] of [
      ['write-1', 'execute'],
      ['write-2', 'execute'],
      ['write-3', 'execute'],
      ['read-1', 'explore'],
    ])
      await tool('SpawnAgent').execute(
        { title: key, task: 'inspect', presetId },
        { ...scope, executionId: key },
      );
    await eventually(() => started.length === 3);
    assert.ok(started.includes('read-1'));
    assert.ok(!started.includes('write-3'));
    const queued = f.db.store
      .listAgentTasks({ parentRunId: root.runId })
      .find((t) => t.title === 'write-3')!;
    const waitController = new AbortController();
    let settled = false;
    const wait = tool('WaitAgents')
      .execute(
        { taskIds: [queued.taskId], afterCursor: 0 },
        { ...scope, signal: waitController.signal },
      )
      .then((result) => {
        settled = true;
        return result;
      });
    await delay(30);
    assert.equal(settled, false);
    await tool('StopAgent').execute({ taskId: queued.taskId }, scope);
    const result = await wait;
    assert.equal(result.type, 'subagents');
    assert.equal(f.db.store.getAgentTask({ taskId: queued.taskId })?.status, 'cancelled');
    const observation = await agents.coordination.beforeStep(root, 'consume');
    assert.ok(observation.length);
    await agents.coordination.afterStep(root, 'consume');
    assert.deepEqual(await agents.coordination.beforeStep(root, 'consume-again'), []);
    assert.ok(result.type === 'subagents');
    const replay = await tool('WaitAgents').execute(
      { taskIds: [queued.taskId], afterCursor: result.cursor },
      scope,
    );
    assert.ok(replay.type === 'subagents');
    assert.equal(replay.cursor, result.cursor);
    assert.deepEqual(await agents.coordination.beforeStep(root, 'after-wait-replay'), []);
    assert.equal(started.includes('write-3'), false);
    assert.equal(agents.coordination.permits(root, 'SpawnAgent'), true);
    const child = f.db.store.getRun(
      f.db.store.listAgentTasks({ parentRunId: root.runId }).find((t) => t.childRunId)!.childRunId!,
    )!;
    assert.equal(agents.coordination.permits(child, 'SpawnAgent'), false);
    assert.equal(agents.coordination.permits(child, 'Ask'), false);
    assert.equal(agents.coordination.permits(child, 'Todo'), false);
    assert.equal(agents.coordination.permits(child, 'ContextArchive'), true);
    f.db.store.createSession({ sessionId: 'other', title: 'other', conversationMode: 'work' });
    await assert.rejects(
      agents.request({ action: 'stop', sessionId: 'other', taskId: queued.taskId }),
    );
  } finally {
    await f.close();
  }
});

for (const approval of [false, true])
  test(
    `停止父运行收拢子运行：${approval ? '审批等待' : '模型生成'}`,
    { timeout: 10000 },
    async () => {
      const f = await fixture();
      let requests = 0;
      let parentRequests = 0;
      const agents = createAgentService({
        store: f.store,
        cancelRun: (id) => runs.cancel(id),
      });
      const permissions = createToolPermissions(f.store, createWorkspacePaths());
      let executed = false;
      const model: ModelDriver = {
        toolsSupported: true,
        async *stream({ signal }) {
          requests++;
          if (approval) {
            yield {
              type: 'tool-call',
              id: 'fetch',
              name: 'WebFetch',
              input: { url: 'https://example.com' },
            };
            yield { type: 'finish', toolCalls: true };
            return;
          }
          await new Promise<void>((r) => {
            signal.addEventListener('abort', () => r(), { once: true });
            if (signal.aborted) r();
          });
          yield { type: 'aborted', reason: 'cancelled' };
        },
      };
      const parent: ModelDriver = {
        toolsSupported: true,
        async *stream() {
          if (parentRequests++ === 0) {
            yield {
              type: 'tool-call',
              id: 'spawn',
              name: 'SpawnAgent',
              input: { title: 'Inspect', task: 'inspect' },
            };
            yield { type: 'finish', toolCalls: true };
          } else {
            yield { type: 'text-delta', delta: 'waiting' };
            yield { type: 'finish' };
          }
        },
      };
      const runs = createRunController({
        store: f.store,
        coordination: agents.coordination,
        tools: {
          definitions: [
            ...agents.tools,
            {
              name: 'WebFetch',
              description: 'fetch',
              inputSchema: z.object({ url: z.string() }),
              execute: async () => {
                executed = true;
                throw new Error('must not execute');
              },
            },
          ],
          store: f.store,
          finished: agents.finished,
          authorize: async (run, record, signal, pending) =>
            record.name === 'WebFetch'
              ? permissions.authorize(run, record, signal, pending)
              : { workspaceRoot: resolve('.'), signal },
          release: permissions.release,
        },
        emit: () => {},
      });
      try {
        const root = await runs.start({
          sessionId: 'root',
          requestKey: 'cancel',
          content: 'inspect',
          modelRef: 'test',
          workspaceRoot: resolve('.'),
          model: parent,
          loadHistory: async () => [],
          admitted: async (run) =>
            agents.registerParent(run, async (task) =>
              runs.start({
                agentTaskId: task.taskId,
                sessionId: task.childSessionId,
                requestKey: task.taskId,
                content: task.task,
                modelRef: 'test',
                workspaceRoot: resolve('.'),
                model,
                loadHistory: async () => [],
                admitted: (run) => agents.bind(task, run),
              }),
            ),
        });
        await eventually(() => f.db.store.isAgentWaiting(root.runId));
        if (approval)
          await eventually(
            () =>
              f.db.store.listAgentTasks({ parentRunId: root.runId })[0]?.phase ===
              'waitingApproval',
          );
        runs.cancel(root.runId);
        await eventually(() => f.db.store.getRun(root.runId)?.status === 'cancelled');
        assert.ok(
          f.db.store
            .listAgentTasks({ rootSessionId: 'root' })
            .every((t) => t.status === 'cancelled'),
        );
        assert.equal(requests, 1);
        assert.equal(executed, false);
        for (const task of f.db.store.listAgentTasks({ parentRunId: root.runId })) {
          assert.equal(f.db.store.listApprovals(task.childSessionId).length, 0);
        }
      } finally {
        await runs.dispose();
        await f.close();
      }
    },
  );

test('子任务快照保留真实归属，主轮改动卡与撤销计划汇总子任务', async () => {
  const f = await fixture();
  try {
    f.db.store.beginRun(startInput());
    const t = f.db.store.createAgentTask(task('edit'));
    const child = f.db.store.beginRun({
      ...startInput(t.childSessionId, 'child-run'),
      agentTaskId: t.taskId,
    });
    f.db.store.beginModelStep({ runId: child.runId, stepId: 'step', ordinal: 0 });
    const sql = new DatabaseSync(f.config.databasePath);
    try {
      sql
        .prepare(
          "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at) VALUES('edit-tool',?,'step','edit',?,'part',0,'Write','cancelled',1,1)",
        )
        .run(child.runId, child.outputMessageId);
    } finally {
      sql.close();
    }
    const change = f.db.store.beginFileChange({
      sessionId: child.sessionId,
      runId: child.runId,
      messageId: child.outputMessageId,
      stepId: 'step',
      executionId: 'edit-tool',
      workspaceRoot: '/workspace',
      path: 'new.txt',
      absolutePath: '/workspace/new.txt',
      existedBefore: false,
      beforeContent: null,
      beforeRevision: null,
      afterContent: 'saved',
      writeAdded: 1,
      writeDeleted: 0,
    });
    f.db.store.settleFileChange({ changeId: change.changeId, state: 'committed' });
    assert.equal(f.db.store.getFileChange(change.changeId)?.runId, child.runId);
    const card = f.db.store.queryLatestFileChangeCard({ sessionId: 'root' });
    assert.equal(card?.runId, 'parent');
    assert.equal(card?.total, 1);
    assert.deepEqual(card?.files[0]?.sourceTasks, ['edit']);
    const context = f.db.store.loadFileChangeRewindContext({ sessionId: 'root', runId: 'parent' });
    assert.equal(context.changes.length, 1);
    assert.equal(context.latestRunId, 'parent');
    assert.equal(context.hasRunningRun, true);
    assert.equal(
      f.db.store.beginFileChangeRewind({
        sessionId: 'root',
        runId: 'parent',
        rewindId: 'rewind',
        plan: [
          {
            changeId: change.changeId,
            action: 'delete',
            expectedSha: context.changes[0]!.afterSha,
          },
        ],
      }),
      true,
    );
    assert.equal(f.db.store.getFileChangeRewind({ rewindId: 'rewind' })?.items.length, 1);
  } finally {
    await f.close();
  }
});

test('补充指令和主代理通知原子保存，后续子运行不能消费属于父运行的结果', async () => {
  const f = await fixture();
  try {
    f.db.store.beginRun(startInput());
    const t = f.db.store.createAgentTask(task('messages'));
    const instruction = f.db.store.addAgentEvent({
      runId: 'parent',
      taskId: t.taskId,
      kind: 'steer',
      text: 'check risks',
      requestKey: 'user-extra',
      notifyParent: true,
    });
    assert.equal(f.db.store.pendingAgentEvents('root').length, 2);
    assert.equal(f.db.store.pendingAgentEvents(t.childSessionId).length, 1);
    const child = f.db.store.beginRun({
      ...startInput(t.childSessionId, 'child'),
      agentTaskId: t.taskId,
    });
    f.db.store.stageAgentEvents({
      runId: 'parent',
      deliveryRunId: child.runId,
      stepId: 'failed-step',
      eventIds: [instruction.eventId],
    });
    f.db.store.finishRun({ runId: child.runId, revision: 1, status: 'failed', content: 'partial' });
    f.db.store.finishAgentTask({ taskId: t.taskId, status: 'failed', result: 'partial' });
    const next = f.db.store.createAgentTask({ ...t, taskId: 'next', executionId: 'followup' });
    const followup = f.db.store.beginRun({
      ...startInput(t.childSessionId, 'followup'),
      agentTaskId: next.taskId,
    });
    const pending = f.db.store.pendingAgentEvents(t.childSessionId);
    assert.deepEqual(
      pending.map((e) => e.eventId),
      [instruction.eventId],
    );
    f.db.store.stageAgentEvents({
      runId: 'parent',
      deliveryRunId: followup.runId,
      stepId: 'next-step',
      eventIds: [instruction.eventId],
    });
    f.db.store.acknowledgeAgentEvents('next-step');
    assert.equal(
      f.db.store
        .readAgentEvents({ runId: 'parent', pending: true })
        .filter((e) => e.kind === 'result').length,
      1,
    );
    assert.equal(f.db.store.closeAgentInbox(followup.runId), true);
    assert.throws(
      () =>
        f.db.store.addAgentEvent({
          runId: followup.runId,
          taskId: next.taskId,
          kind: 'steer',
          text: 'late',
          requestKey: 'late',
        }),
      /正在完成/,
    );
  } finally {
    await f.close();
  }
});

test('父子用量包含压缩请求，按实际归属汇总且未知字段不当作零', async () => {
  const f = await fixture();
  try {
    f.db.store.beginRun(startInput());
    const t = f.db.store.createAgentTask(task('usage'));
    const child = f.db.store.beginRun({
      ...startInput(t.childSessionId, 'child'),
      agentTaskId: t.taskId,
    });
    for (const [run, session, total] of [
      ['parent', 'root', 20],
      [child.runId, child.sessionId, 30],
    ] as const) {
      f.db.store.beginContextCompactionAttempt({
        attemptId: run,
        runId: run,
        sessionId: session,
        modelId: 'test',
      });
      f.db.store.completeContextCompactionAttempt({
        attemptId: run,
        runId: run,
        usage: {
          inputTokens: total - 5,
          outputTokens: 5,
          totalTokens: total,
          reasoningTokens: null,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      });
    }
    const usage = f.db.store.getAgentUsage('parent');
    assert.equal(usage.entries.length, 2);
    assert.equal(usage.total.requests, 2);
    assert.equal(usage.total.summaryRequests, 2);
    assert.equal(usage.total.tokens.totalTokens, 50);
    assert.equal(usage.total.tokens.reasoningTokens, null);
    f.db.store.beginContextCompactionAttempt({
      attemptId: 'unknown',
      runId: child.runId,
      sessionId: child.sessionId,
      modelId: 'test',
    });
    f.db.store.failContextCompactionAttempt({
      attemptId: 'unknown',
      runId: child.runId,
      status: 'failed',
    });
    assert.equal(f.db.store.getAgentUsage('parent').total.tokens.totalTokens, null);
    assert.equal(
      f.db.store.getAgentUsage('parent').entries.find((e) => e.runId === 'parent')?.tokens
        .totalTokens,
      20,
    );
  } finally {
    await f.close();
  }
});

test(
  '同一步委派两个任务实际并行，完成后追问复用身份并创建独立运行',
  { timeout: 10000 },
  async () => {
    const f = await fixture();
    const release = Promise.withResolvers<void>();
    let parentCalls = 0;
    let followed = false;
    const longFollowup = '继续核对'.repeat(3000);
    let childCalls = 0;
    const agents = createAgentService({ store: f.store, cancelRun: (id) => runs.cancel(id) });
    const child: ModelDriver = {
      toolsSupported: true,
      async *stream() {
        childCalls++;
        await release.promise;
        yield { type: 'text-delta', delta: 'checked' };
        yield { type: 'finish' };
      },
    };
    const parent: ModelDriver = {
      toolsSupported: true,
      async *stream() {
        parentCalls++;
        if (parentCalls === 1) {
          for (const id of ['a', 'b'])
            yield { type: 'tool-call', id, name: 'SpawnAgent', input: { title: id, task: id } };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        const tasks = f.db.store.listAgentTasks({ rootSessionId: 'root' });
        if (!followed && tasks.filter((t) => t.status === 'completed').length === 2) {
          followed = true;
          yield {
            type: 'tool-call',
            id: 'followup',
            name: 'SendAgent',
            input: { agentId: tasks[0]!.agentId, message: longFollowup },
          };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        yield { type: 'text-delta', delta: 'report' };
        yield { type: 'finish' };
      },
    };
    const runs = createRunController({
      store: f.store,
      coordination: agents.coordination,
      tools: { definitions: agents.tools, store: f.store, finished: agents.finished },
      emit: () => {},
    });
    try {
      const root = await runs.start({
        sessionId: 'root',
        requestKey: 'parallel',
        content: 'inspect',
        modelRef: 'test',
        workspaceRoot: resolve('.'),
        model: parent,
        loadHistory: async () => [],
        admitted: async (run) =>
          agents.registerParent(run, (t) =>
            runs.start({
              agentTaskId: t.taskId,
              sessionId: t.childSessionId,
              requestKey: t.taskId,
              content: t.task,
              modelRef: 'test',
              workspaceRoot: resolve('.'),
              model: child,
              loadHistory: async () => [],
              admitted: (run) => agents.bind(t, run),
            }),
          ),
      });
      await eventually(() => childCalls === 2 && f.db.store.isAgentWaiting(root.runId));
      assert.equal(f.db.store.listAgentTasks({ parentRunId: root.runId, active: true }).length, 2);
      assert.equal(parentCalls, 2);
      release.resolve();
      await eventually(() => f.db.store.getRun(root.runId)?.status === 'completed');
      const tasks = f.db.store.listAgentTasks({ parentRunId: root.runId });
      assert.equal(tasks.length, 3);
      assert.equal(
        tasks.some((t) => t.task === longFollowup),
        true,
      );
      assert.equal(childCalls, 3);
      assert.equal(new Set(tasks.map((t) => t.agentId)).size, 2);
      assert.equal(new Set(tasks.map((t) => t.childRunId)).size, 3);
      assert.equal(new Set(tasks.map((t) => t.childSessionId)).size, 2);
      assert.equal(f.db.store.listSessions({ limit: 100 }).items.length, 1);
      assert.equal(
        tasks.every((t) => t.status === 'completed'),
        true,
      );
    } finally {
      release.resolve();
      await runs.dispose();
      await f.close();
    }
  },
);
