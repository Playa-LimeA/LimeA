import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { TeamReadAccess, TeamReadStore } from '../ports/team-read-store.ts';
import type { TeamReadFiles } from '../ports/team-read-files.ts';
import type { ImageFiles } from '../ports/image-files.ts';
import { IMAGE_READ_TIMEOUT_MS } from '../../shared/contracts/tools/image-read.ts';
import { createTeamReadService } from './team-read.ts';

const path = 'C:\\folder\\notes.txt';
const run = { runId: 'run', sessionId: 'team' } as RunRecord;
const execution = {
  executionId: 'file-read',
  name: 'Read',
  input: { file_path: path },
} as ToolExecution;

function fixture(
  request = execution,
  media?: Pick<TeamReadFiles, 'readImageBytes'> & Pick<ImageFiles, 'captureBytes'>,
) {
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
    readImageBytes:
      media?.readImageBytes ??
      (async () => {
        throw new Error('Unexpected image read');
      }),
    searchRoot: async () => {
      throw new Error('Unexpected directory scan');
    },
    glob: async () => {
      throw new Error('Unexpected directory scan');
    },
  };
  const signal = new AbortController().signal;
  const service = createTeamReadService(
    store,
    files,
    async (_execution, _signal, onPending) => {
      await onPending();
      await decision.promise;
    },
    media,
  );
  const authorization = service.authorization(run, request, signal, async () => pending.resolve());
  return { access, authorization, decision, pending, service, signal };
}

test('a setting change during a file approval invalidates the pending execution', async () => {
  const { access, authorization, decision, pending } = fixture();
  await pending.promise;
  access.revision++;
  decision.resolve();
  await assert.rejects(authorization, { code: 'team-read-settings-changed' });
});

test('ReadImage shares a single time limit across the verified read and image preparation', async (t) => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, IMAGE_READ_TIMEOUT_MS);
    return deadline.signal;
  });
  let readSignal: AbortSignal | undefined;
  const request = { ...execution, name: 'ReadImage' as const };
  const { authorization, decision, pending, service } = fixture(request, {
    async readImageBytes(_file, _directory, signal) {
      readSignal = signal;
      return new Uint8Array([1]);
    },
    async captureBytes(_bytes, _id, _path, signal) {
      assert.equal(signal, readSignal);
      deadline.abort();
      signal.throwIfAborted();
      throw new Error('Timed-out image must not appear in the model');
    },
  });
  await pending.promise;
  decision.resolve();
  const scope = await authorization;
  await assert.rejects(
    service.definitions.ReadImage!.execute(request.input, {
      ...scope,
      runId: run.runId,
      executionId: request.executionId,
    }),
    { code: 'image-timeout' },
  );
});

test('revoking file settings before the next model step replaces the current raw result with a receipt', async () => {
  const { access, authorization, decision, pending, service, signal } = fixture();
  await pending.promise;
  decision.resolve();
  const scope = await authorization;
  const attached: ModelMessage = {
    role: 'user',
    content: [{ type: 'file', mediaType: 'image/png', data: 'user-provided-image' }],
  };
  const messages: ModelMessage[] = [
    attached,
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolName: 'Read',
          toolCallId: 'call',
          output: { type: 'text', value: '{"type":"text","content":"local-file-body"}' },
        },
        {
          type: 'tool-result',
          toolName: 'Glob',
          toolCallId: 'found',
          output: { type: 'text', value: '{"type":"glob","files":["private-found-name"]}' },
        },
        {
          type: 'tool-result',
          toolName: 'ReadImage',
          toolCallId: 'picture',
          output: {
            type: 'text',
            value: '{"type":"image-reference","filePath":"private-image-path"}',
          },
        },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'file', mediaType: 'image/png', data: 'local-image-pixels' }],
      providerOptions: { limea: { runtimeImageContext: true } },
    },
  ];
  assert.deepEqual(await service.project(run.runId, messages), messages);
  access.revision++;
  await assert.rejects(
    service.definitions.Read!.execute(execution.input, {
      ...scope,
      signal,
      runId: run.runId,
      executionId: execution.executionId,
    }),
    { code: 'team-read-settings-changed' },
  );
  const redacted = await service.project(run.runId, messages);
  assert.equal(redacted[0], attached);
  const projected = JSON.stringify(redacted);
  assert.match(projected, /team-read-receipt/);
  assert.doesNotMatch(
    projected,
    /local-file-body|private-found-name|private-image-path|local-image-pixels/,
  );
});
