import { mergeCommandTaskPages } from './command-task-pages.ts';
import {
  PROCESS_GROUP_POLICY_VERSION,
  type CommandRecord,
} from '../../../../shared/contracts/commands.ts';
import { usesProcessGroupCleanup } from './tools/command-context.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useCommandRuntime } from './use-command-runtime.ts';
import type {
  CommandRuntimeApi,
  CommandRuntimeSnapshot,
} from '../../../../shared/contracts/command-runtime.ts';

test('command snapshot polling slows while idle, refreshes on run start and ignores old session replies', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const saved = new Map(
    ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    value: true,
  });
  const empty: CommandRuntimeSnapshot = {
    records: [],
    runId: null,
    waiting: false,
    queued: [],
    instructions: [],
    deliveredExecutionIds: [],
    failedRunExecutionIds: [],
  };
  const late = Promise.withResolvers<CommandRuntimeSnapshot>();
  const calls: string[] = [];
  const services: CommandRuntimeApi = {
    async commandRuntime(input) {
      calls.push(input.sessionId);
      return input.sessionId === 'slow'
        ? late.promise
        : { ...empty, instructions: [input.sessionId] };
    },
  };
  let current!: CommandRuntimeSnapshot;
  function Harness({
    sessionId,
    active = true,
    running = false,
  }: {
    sessionId: string;
    active?: boolean;
    running?: boolean;
  }) {
    current = useCommandRuntime(services, sessionId, active, running);
    return null;
  }
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => root.render(createElement(Harness, { sessionId: 'idle' })));
    await act(async () => {
      await delay(650);
    });
    assert.deepEqual(calls, ['idle'], 'idle snapshots must not poll every 500 ms');
    await act(async () =>
      root.render(createElement(Harness, { sessionId: 'idle', running: true })),
    );
    assert.equal(calls.length, 2, 'starting a run refreshes immediately');
    await act(async () => {
      await delay(650);
    });
    assert.equal(calls.length, 3, 'running snapshots retain prompt refresh');
    await act(async () => root.render(createElement(Harness, { sessionId: 'slow' })));
    await act(async () => root.render(createElement(Harness, { sessionId: 'new' })));
    await act(async () => {
      late.resolve({ ...empty, instructions: ['old reply'] });
      await late.promise;
    });
    assert.deepEqual(current.instructions, ['new']);
    await act(async () => root.render(createElement(Harness, { sessionId: 'new', active: false })));
    const count = calls.length;
    await act(async () => {
      await delay(650);
    });
    assert.equal(calls.length, count);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('command history preserves page metadata and records displaced from the live window', () => {
  const record = (executionId: string, revision = 1) =>
    ({ executionId, revision }) as CommandRecord;
  const first = {
    records: [record('new'), record('edge')],
    deliveredExecutionIds: ['edge'],
    failedRunExecutionIds: [],
  };
  const older = {
    records: [record('old')],
    deliveredExecutionIds: ['old'],
    failedRunExecutionIds: ['old'],
  };
  let cached = mergeCommandTaskPages(null, first);
  cached = mergeCommandTaskPages(cached, older);
  const next = {
    records: [record('newer'), record('new')],
    deliveredExecutionIds: [],
    failedRunExecutionIds: [],
  };
  cached = mergeCommandTaskPages(cached, next);
  assert.deepEqual(
    new Set(cached.records.map((r) => r.executionId)),
    new Set(['newer', 'new', 'edge', 'old']),
  );
  assert.ok(cached.deliveredExecutionIds.includes('old'));
  assert.ok(cached.deliveredExecutionIds.includes('edge'));
  assert.deepEqual(cached.failedRunExecutionIds, ['old']);
  const changed = mergeCommandTaskPages(cached, {
    records: [record('old', 2)],
    deliveredExecutionIds: [],
    failedRunExecutionIds: [],
  });
  assert.equal(changed.records.find((r) => r.executionId === 'old')?.revision, 2);
  assert.equal(
    changed.deliveredExecutionIds.includes('old'),
    false,
    'old result version flags must not survive a fresh record',
  );
  assert.equal(changed.failedRunExecutionIds.includes('old'), false);
});

test('process-group policy renders cleanup scope notice while other policies do not', () => {
  assert.equal(usesProcessGroupCleanup({ policyVersion: PROCESS_GROUP_POLICY_VERSION }), true);
  for (const policyVersion of [
    'bwrap-full:v1',
    'bwrap:v1',
    'mxc:28fbad40e17415c3c08eed8a4bbba0aac48725f5:v1',
    'windows-job-v2',
  ]) {
    assert.equal(usesProcessGroupCleanup({ policyVersion }), false, policyVersion);
  }
  assert.equal(usesProcessGroupCleanup(null), false);
  assert.equal(usesProcessGroupCleanup(undefined), false);
});
