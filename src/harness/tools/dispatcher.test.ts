import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { z } from 'zod';
import { FileReadError } from '../ports/file-reader.ts';
import type { ToolExecution, ToolStore } from '../ports/tool-store.ts';
import { dispatchTool } from './dispatcher.ts';

test('授权作用域撤销会终止工具，已经派发的外写仍登记为结果未知', async () => {
  for (const write of [false, true]) {
    let record: ToolExecution = {
      executionId: 'tool',
      stepId: 'step',
      callId: 'call',
      runId: 'run',
      messageId: 'message',
      name: 'plugin_0123456789abcdef_fixture',
      status: 'input-streaming',
      result: null,
      startedAt: null,
      finishedAt: null,
    };
    const unexpected = async () => {
      throw new Error('unexpected store call');
    };
    const store: ToolStore = {
      captureToolPolicy: unexpected,
      beginModelStep: unexpected,
      finishModelStep: unexpected,
      beginTool: unexpected,
      getLatestReadSnapshot: unexpected,
      async queueTool({ input }) {
        record = { ...record, ...(input ? { input } : {}), status: 'queued' };
        return record;
      },
      async claimTool() {
        record = { ...record, status: 'running', startedAt: 1 };
        return { claimed: true, record };
      },
      async finishTool({ status }) {
        record = { ...record, status, finishedAt: 2 };
        return record;
      },
      async getToolExecution() {
        return record;
      },
    };
    const run = new AbortController();
    const grant = new AbortController();
    const started = Promise.withResolvers<void>();
    let calls = 0;
    const completion = dispatchTool({
      record,
      store,
      input: {},
      workspaceRoot: '',
      signal: run.signal,
      publish() {},
      authorize: async () => ({ workspaceRoot: '', signal: grant.signal }),
      readConnectionWriteStatus: async () => 'pending',
      definition: {
        name: record.name,
        description: 'Fixture',
        inputSchema: z.object({}),
        requiresWriteOutcomeConfirmation: write,
        async execute(_input, { signal }) {
          calls++;
          started.resolve();
          await once(signal, 'abort');
          throw new FileReadError('read-cancelled');
        },
      },
    });
    await started.promise;
    grant.abort();
    assert.equal((await completion).status, write ? 'unknown' : 'cancelled');
    assert.equal(calls, 1);
    assert.equal(run.signal.aborted, false);
  }
});
