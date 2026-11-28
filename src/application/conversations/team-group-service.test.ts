import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import type { TeamGroupRoom } from '../../shared/contracts/team-group.ts';
import type { BackendModelContext } from '../../shared/protocol/backend.ts';
import type { TeamGroupClaim, TeamGroupStore } from '../ports/team-group-store.ts';
import { createTeamGroupService } from './team-group-service.ts';

const roomId = `room:${randomUUID()}`;
const model: BackendModelContext = {
  connection: { offeringId: 'fixture-model', apiKey: 'fixture' },
  userProfile: DEFAULT_USER_PROFILE,
};

function claim(characterId: string): TeamGroupClaim {
  const replyId = randomUUID();
  return {
    roomId,
    batchId: randomUUID(),
    replyId,
    sessionId: `team-group:${replyId}`,
    characterId,
    requestKey: randomUUID(),
    attempt: 1,
    generation: 1,
    content: '群消息',
    context: [],
  };
}

function makeStore(overrides: Partial<TeamGroupStore>): TeamGroupStore {
  return {
    teamGroupCommand: async () => ({
      result: { kind: 'room', room: { roomId, batch: null, messages: [] } },
      changedRoomIds: [],
      cancelRunIds: [],
    }),
    claimTeamGroupReply: async () => null,
    failTeamGroupReply: async () => false,
    canStartTeamGroupReply: async () => true,
    recoverTeamGroupReplies: async () => {},
    teamGroupRun: async () => null,
    isTeamGroupSession: async () => true,
    markTeamGroupRunUnconfirmed: async () => false,
    listRevokedTeamGroupRuns: async () => [],
    listTeamGroupRoomsForCharacter: async () => [],
    ...overrides,
  };
}

test('停止阻塞在模型解析的回复后，新批次无需等待旧连接回执', { timeout: 5000 }, async () => {
  const first = claim('member-1');
  const second = claim('member-2');
  const enteredResolver = Promise.withResolvers<void>();
  const oldModel = Promise.withResolvers<BackendModelContext>();
  const started = Promise.withResolvers<string>();
  const requests: string[] = [];
  const errors: unknown[] = [];
  let waiting: TeamGroupClaim | undefined;
  let revoked = false;
  const service = createTeamGroupService({
    store: makeStore({
      async teamGroupCommand(input) {
        if (input.op === 'send') waiting = input.text === '第一条' ? first : second;
        if (input.op === 'stop') revoked = true;
        return {
          result: { kind: 'room', room: { roomId, batch: null, messages: [] } },
          changedRoomIds: [roomId],
          cancelRunIds: [],
        };
      },
      async claimTeamGroupReply() {
        const selected = waiting;
        waiting = undefined;
        return selected ?? null;
      },
      async canStartTeamGroupReply(ref) {
        return ref.replyId !== first.replyId || !revoked;
      },
    }),
    ready: Promise.resolve(),
    async resolveModel(characterId) {
      if (characterId !== first.characterId) return model;
      enteredResolver.resolve();
      return oldModel.promise;
    },
    async start(selected) {
      requests.push(selected.characterId);
      started.resolve(selected.characterId);
      return { runId: randomUUID() };
    },
    cancel: () => {},
    changed: () => {},
    onError: (error) => errors.push(error),
  });
  try {
    await service.request({
      op: 'send',
      roomId,
      requestKey: randomUUID(),
      text: '第一条',
      audience: { kind: 'members', memberIds: [first.characterId] },
    });
    await enteredResolver.promise;
    await service.request({
      op: 'stop',
      roomId,
      batchId: first.batchId,
      generation: first.generation,
    });
    await service.request({
      op: 'send',
      roomId,
      requestKey: randomUUID(),
      text: '第二条',
      audience: { kind: 'members', memberIds: [second.characterId] },
    });
    assert.equal(await started.promise, second.characterId);
    oldModel.resolve(model);
    await setImmediate();
    assert.deepEqual(requests, [second.characterId]);
    assert.deepEqual(errors, []);
  } finally {
    await service.dispose();
  }
});

test('群快照只叠加当前尝试的流式正文，迟到收尾不会清掉新尝试', { timeout: 5000 }, async () => {
  const previous = claim('member-1');
  const current = { ...previous, attempt: 2, generation: 2, requestKey: randomUUID() };
  const oldRun = randomUUID();
  const newRun = randomUUID();
  const posted = Promise.withResolvers<void>();
  const errors: unknown[] = [];
  let saved: TeamGroupRoom = {
    roomId,
    batch: { id: current.batchId, generation: current.generation, status: 'running' },
    messages: [
      {
        id: current.batchId,
        text: current.content,
        createdAt: 1,
        replyToId: null,
        replies: [
          {
            id: current.replyId,
            characterId: current.characterId,
            authorName: '成员',
            status: 'running',
            attempt: current.attempt,
            text: null,
            publishedAt: null,
            errorCode: null,
            retryable: false,
          },
        ],
      },
    ],
  };
  let waiting = true;
  const service = createTeamGroupService({
    store: makeStore({
      async teamGroupCommand() {
        return { result: { kind: 'room', room: saved }, changedRoomIds: [], cancelRunIds: [] };
      },
      async claimTeamGroupReply() {
        if (!waiting) return null;
        waiting = false;
        return current;
      },
      async teamGroupRun(runId) {
        return runId === oldRun ? previous : null;
      },
    }),
    ready: Promise.resolve(),
    resolveModel: async () => model,
    async start() {
      posted.resolve();
      return { runId: newRun };
    },
    cancel: () => {},
    changed: () => {},
    onError: (error) => errors.push(error),
  });
  try {
    await service.request({ op: 'open', roomId });
    await posted.promise;
    await setImmediate();
    const identity = { sessionId: current.sessionId, messageId: randomUUID() };
    service.onRunEvent({
      ...identity,
      runId: oldRun,
      type: 'output-delta',
      offset: 0,
      delta: '旧正文',
    });
    service.onRunEvent({
      ...identity,
      runId: oldRun,
      type: 'run-finished',
      status: 'failed',
      parts: [],
    });
    service.onRunEvent({
      ...identity,
      runId: newRun,
      type: 'output-delta',
      offset: 0,
      delta: '新正文',
    });
    await setImmediate();
    const opened = await service.request({ op: 'open', roomId });
    assert.equal(opened.kind, 'room');
    assert.equal(opened.room.messages[0]?.replies[0]?.text, '新正文');
    saved = {
      ...saved,
      messages: saved.messages.map((message) => ({
        ...message,
        replies: message.replies.map((reply) => ({ ...reply, status: 'stopping' })),
      })),
    };
    const stopped = await service.request({ op: 'open', roomId });
    assert.equal(stopped.kind, 'room');
    assert.equal(stopped.room.messages[0]?.replies[0]?.text, null);
    assert.deepEqual(errors, []);
  } finally {
    await service.dispose();
  }
});
