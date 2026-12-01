import assert from 'node:assert/strict';
import test from 'node:test';
import { createRunController } from './run-controller.ts';
import type { StartExternalRun, ExternalExecutionContext } from './run-types.ts';
import type { FinishRun, RunRecord } from '../ports/run-store.ts';
import type { RunEvent } from '../ports/run-events.ts';

const binding: StartExternalRun['externalWorkBinding'] = {
  selection: { agentId: 'codex', profileId: 'codex', profileRevision: '1' },
  workspaceId: 'project',
  workspaceRoot: 'E:/fixture-external-work',
  projectKey: 'project-key',
  projectRevision: 1,
  nativeSessionId: null,
  accountId: null,
};

function fixture() {
  const entered = Promise.withResolvers<ExternalExecutionContext>();
  const release = Promise.withResolvers<void>();
  const terminal = Promise.withResolvers<RunEvent>();
  let record: RunRecord;
  let finish: FinishRun | undefined;
  const controller = createRunController({
    store: {
      async beginRun(input) {
        if (input.onlyExisting) throw new Error('admission-unconfirmed');
        record = {
          ...input,
          modelRef: null,
          status: 'running',
          startedAt: 1,
          finishedAt: null,
          errorCode: null,
        };
        return record;
      },
      async saveOutput() {},
      async finishRun(input) {
        finish = input;
        return {
          ...record,
          status: input.status,
          errorCode: input.errorCode ?? null,
          finishedAt: 2,
        };
      },
    },
    emit(event) {
      if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
        terminal.resolve(event);
    },
  });
  const input: StartExternalRun = {
    sessionId: 'session',
    requestKey: 'request',
    content: '运行检查',
    externalWorkBinding: binding,
    async execute(context) {
      entered.resolve(context);
      await release.promise;
      if (context.integrityLost.aborted) return { status: 'failed' };
      context.appendText('已完成');
      return { status: 'completed' };
    },
    async requestStop() {
      return 'terminal';
    },
  };
  return {
    controller,
    entered: entered.promise,
    release: release.resolve,
    terminal: terminal.promise,
    input,
    finished: () => finish,
  };
}

test('已持久化原生成功后停止不覆盖成功', async () => {
  const f = fixture();
  const pendingStop = Promise.withResolvers<'terminal'>();
  const record = await f.controller.startExternal({
    ...f.input,
    requestStop: () => pendingStop.promise,
  });
  const execution = await f.entered;
  assert.ok(f.controller.cancel(record.runId));
  assert.ok(execution.stopPending.aborted);
  assert.equal(execution.signal.aborted, false);
  f.release();
  pendingStop.resolve('terminal');
  const event = await f.terminal;
  assert.equal(event.type, 'run-finished');
  assert.equal(f.finished()?.status, 'completed');
  await f.controller.dispose();
});

test('停止意图写入失败立即触发退场并共享未确认门禁', async () => {
  const f = fixture();
  const record = await f.controller.startExternal({
    ...f.input,
    async requestStop() {
      throw new Error('write failed');
    },
  });
  const execution = await f.entered;
  assert.ok(f.controller.cancel(record.runId));
  const event = await f.terminal;
  assert.equal(event.type, 'run-unconfirmed');
  assert.ok(execution.stopPending.aborted);
  assert.ok(execution.integrityLost.aborted);
  assert.equal(execution.signal.reason, 'external-storage-unconfirmed');
  f.release();
  await assert.rejects(
    f.controller.startExternal({ ...f.input, requestKey: 'new' }),
    /admission-unconfirmed/,
  );
  await assert.rejects(f.controller.dispose(), { code: 'conversation-storage-failed' });
  assert.equal(f.finished(), undefined);
});
