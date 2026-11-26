import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { TeamReadAccess, TeamReadStore } from '../ports/team-read-store.ts';
import type { TeamReadFiles } from '../ports/team-read-files.ts';
import { createTeamReadService } from './team-read.ts';

const path = 'C:\\folder\\notes.txt';
const run = { runId: 'run', sessionId: 'team' } as RunRecord;
const execution = {
  executionId: 'file-read',
  name: 'Read',
  input: { file_path: path },
} as ToolExecution;

function fixture() {
  const access: TeamReadAccess = {
    directory: null,
    mode: 'request',
    effectiveMode: 'request',
    revision: 0,
  };
  const pending = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<void>();
  const store: TeamReadStore = {
    getTeamReadAccess: async () => ({ ...access }),
    getTeamReadRunAccess: async () => ({ ...access }),
    setTeamReadAccess: async () => ({ ...access }),
    hasTeamReadResult: async () => false,
  };
  const files: TeamReadFiles = {
    resolve: () => path,
    directory: async () => ({ path, identity: 'folder' }),
    inspect: async () => ({ path, identity: 'file', insideDirectory: false }),
    read: async () => {
      throw new Error('The test must not read the file');
    },
  };
  const signal = new AbortController().signal;
  const service = createTeamReadService(store, files, async (_execution, _signal, onPending) => {
    await onPending();
    await decision.promise;
  });
  const authorization = service.authorization(run, execution, signal, async () =>
    pending.resolve(),
  );
  return { access, authorization, decision, pending, service, signal };
}

test('a setting change during a file approval invalidates the pending execution', async () => {
  const { access, authorization, decision, pending } = fixture();
  await pending.promise;
  access.revision++;
  decision.resolve();
  await assert.rejects(authorization, { code: 'team-read-settings-changed' });
});

test('revoking file settings before the next model step replaces the current raw result with a receipt', async () => {
  const { access, authorization, decision, pending, service, signal } = fixture();
  await pending.promise;
  decision.resolve();
  const scope = await authorization;
  const messages: ModelMessage[] = [
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolName: 'Read',
          toolCallId: 'call',
          output: { type: 'text', value: '{"type":"text","content":"local-file-body"}' },
        },
      ],
    },
  ];
  assert.deepEqual(await service.project(run.runId, messages), messages);
  access.revision++;
  await assert.rejects(
    service.definition!.execute(execution.input, {
      ...scope,
      signal,
      runId: run.runId,
      executionId: execution.executionId,
    }),
    { code: 'team-read-settings-changed' },
  );
  const projected = JSON.stringify(await service.project(run.runId, messages));
  assert.match(projected, /team-read-receipt/);
  assert.doesNotMatch(projected, /local-file-body/);
});
