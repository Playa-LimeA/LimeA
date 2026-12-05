import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import type { TeamGroupRoom } from '../../shared/contracts/team-group.ts';
import type { BackendModelContext } from '../../shared/protocol/backend.ts';
import type {
  TeamGroupClaim,
  TeamGroupRouting,
  TeamGroupRoutingChoice,
  TeamGroupStore,
} from '../ports/team-group-store.ts';
import { createTeamGroupService } from './team-group-service.ts';

const roomId = `room:${randomUUID()}`;
const emptyRoom: TeamGroupRoom = {
  roomId,
  replyMode: { kind: 'mentions' },
  replyModeRevision: 0,
  batch: null,
  messages: [],
};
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
      result: { kind: 'room', room: emptyRoom },
      changedRoomIds: [],
      cancelRunIds: [],
    }),
    readTeamGroupRouting: async () => null,
    claimTeamGroupRouting: async () => true,
    resolveTeamGroupRouting: async () => false,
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
          result: { kind: 'room', room: emptyRoom },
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
    ...emptyRoom,
    batch: { id: current.batchId, generation: current.generation, status: 'running' },
    messages: [
      {
        id: current.batchId,
        sequence: 1,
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
            publishedSequence: null,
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

test('停止自动选择后忽略迟到决定，恢复时用兜底且无需再调用模型', { timeout: 5000 }, async () => {
  const candidates = [
    { id: 'member-1', name: '成员一' },
    { id: 'member-2', name: '成员二' },
  ];
  const first: TeamGroupRouting = {
    roomId,
    batchId: randomUUID(),
    generation: 1,
    candidates,
    fallbackMemberId: candidates[0]?.id,
    content: '第一条',
    context: [],
    fallbackOnly: false,
  };
  const resumed = { ...first, batchId: randomUUID(), generation: 2, fallbackOnly: true };
  const modelStarted = Promise.withResolvers<AbortSignal>();
  const modelResult = Promise.withResolvers<TeamGroupRoutingChoice>();
  const resolved = Promise.withResolvers<void>();
  const errors: unknown[] = [];
  const decisions: { batchId: string; choice: TeamGroupRoutingChoice }[] = [];
  let pending: TeamGroupRouting | null = first;
  let modelCalls = 0;
  const service = createTeamGroupService({
    store: makeStore({
      async teamGroupCommand(input) {
        if (input.op === 'stop') pending = null;
        if (input.op === 'continue') pending = resumed;
        return {
          result: { kind: 'room', room: emptyRoom },
          changedRoomIds: [roomId],
          cancelRunIds: [],
        };
      },
      readTeamGroupRouting: async () => pending,
      async resolveTeamGroupRouting({ batchId, choice }) {
        decisions.push({ batchId, choice });
        pending = null;
        resolved.resolve();
        return true;
      },
    }),
    ready: Promise.resolve(),
    async route(_input, signal) {
      modelCalls += 1;
      modelStarted.resolve(signal);
      return modelResult.promise;
    },
    resolveModel: async () => null,
    start: async () => ({ runId: randomUUID() }),
    cancel: () => {},
    changed: () => {},
    onError: (error) => errors.push(error),
  });
  try {
    await service.request({ op: 'open', roomId });
    const signal = await modelStarted.promise;
    await service.request({ op: 'stop', roomId, batchId: first.batchId, generation: 1 });
    assert.equal(signal.aborted, true);
    await service.request({ op: 'continue', roomId, batchId: resumed.batchId, generation: 1 });
    await resolved.promise;
    modelResult.resolve({ kind: 'everyone' });
    await setImmediate();
    assert.equal(modelCalls, 1);
    assert.deepEqual(decisions, [{ batchId: resumed.batchId, choice: { kind: 'fallback' } }]);
    assert.deepEqual(errors, []);
  } finally {
    await service.dispose();
  }
});

test('自动选择落库暂时失败时重新提交同一决定，模型只调用一次', { timeout: 5000 }, async () => {
  const routing: TeamGroupRouting = {
    roomId,
    batchId: randomUUID(),
    generation: 1,
    candidates: [
      { id: 'member-1', name: '成员一' },
      { id: 'member-2', name: '成员二' },
    ],
    content: '群消息',
    context: [],
    fallbackOnly: false,
  };
  const ready = Promise.withResolvers<void>();
  const writeError = new Error('temporary storage failure');
  const choice = { kind: 'member', memberId: 'member-2' } as const;
  const choices: TeamGroupRoutingChoice[] = [];
  const errors: unknown[] = [];
  let modelCalls = 0;
  const service = createTeamGroupService({
    store: makeStore({
      readTeamGroupRouting: async () => (choices.length < 2 ? routing : null),
      async resolveTeamGroupRouting(input) {
        choices.push(input.choice);
        if (choices.length === 1) throw writeError;
        ready.resolve();
        return true;
      },
    }),
    ready: Promise.resolve(),
    async route() {
      modelCalls += 1;
      return choice;
    },
    resolveModel: async () => null,
    start: async () => ({ runId: randomUUID() }),
    cancel: () => {},
    changed: () => {},
    onError: (error) => errors.push(error),
  });
  try {
    await service.request({ op: 'open', roomId });
    await ready.promise;
    assert.equal(modelCalls, 1);
    assert.deepEqual(choices, [choice, choice]);
    assert.deepEqual(errors, [writeError]);
  } finally {
    await service.dispose();
  }
});

test('房间结果出口统一投影工具显示名并剥离内部 tool 标识', async () => {
  const roomWithTools: TeamGroupRoom = {
    ...emptyRoom,
    messages: [
      {
        id: randomUUID(),
        sequence: 1,
        text: '请发邮件',
        createdAt: 1,
        replyToId: null,
        replies: [
          {
            id: randomUUID(),
            characterId: 'member-1',
            authorName: 'A',
            status: 'completed',
            attempt: 1,
            text: '已发送',
            publishedSequence: 2,
            publishedAt: 2,
            errorCode: null,
            retryable: false,
            toolCalls: 2,
            tools: [
              {
                title: '历史标题',
                status: 'write-confirmed',
                count: 1,
                tool: 'plugin_0123456789abcdef_send_message',
              } as TeamGroupRoom['messages'][number]['replies'][number]['tools'] extends
                (infer T)[] | undefined
                ? T
                : never,
              {
                title: '',
                status: 'call-failed',
                count: 1,
                tool: 'plugin_fedcba9876543210_removed_tool',
              } as TeamGroupRoom['messages'][number]['replies'][number]['tools'] extends
                (infer T)[] | undefined
                ? T
                : never,
            ],
          },
        ],
      },
    ],
  };
  const service = createTeamGroupService({
    store: makeStore({
      teamGroupCommand: async () => ({
        result: { kind: 'room', room: roomWithTools },
        changedRoomIds: [],
        cancelRunIds: [],
      }),
    }),
    ready: Promise.resolve(),
    resolveModel: async () => null,
    start: async () => ({ runId: randomUUID() }),
    cancel: () => {},
    changed: () => {},
    onError: () => {},
    createToolTitleFormatter: () => (item) =>
      item.tool === 'plugin_0123456789abcdef_send_message'
        ? 'Gmail · 发送邮件'
        : item.title || (item.tool?.replace(/^plugin_[a-f0-9]+_/i, '') ?? ''),
  });
  try {
    const res = await service.request({ op: 'open', roomId });
    assert.equal(res.kind, 'room');
    const tools = res.room.messages[0]!.replies[0]!.tools!;
    assert.deepEqual(tools, [
      { title: 'Gmail · 发送邮件', status: 'write-confirmed', count: 1 },
      { title: 'removed_tool', status: 'call-failed', count: 1 },
    ]);
    assert.doesNotMatch(
      JSON.stringify(res.room),
      /plugin_0123456789abcdef|plugin_fedcba9876543210/,
    );
  } finally {
    await service.dispose();
  }
});
