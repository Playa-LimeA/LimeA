import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { readMimoReferenceAudio } from '../../infrastructure/filesystem/mimo-reference-audio.ts';
import { createSpeechService } from './speech-service.ts';
import type { SpeechProvider } from '../ports/speech-provider.ts';
import type { SpeechStore } from '../ports/speech-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { DEFAULT_SPEECH_CONFIG, type SpeechEvent } from '../../shared/contracts/speech.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { teamNoticeInputId } from '../../shared/contracts/team-notice.ts';
import type { SpeechVoice } from '../../shared/contracts/speech-voices.ts';
import { DatabaseSync } from 'node:sqlite';

const sampleVoice = (voiceId: string, name = voiceId): SpeechVoice => ({
  providerId: 'limea.minimax',
  voiceId,
  name,
  kind: 'cloned',
  description: ['测试音色'],
  createdTime: '2026-10-18',
});

async function fixture(t: test.TestContext, changes: Partial<SpeechProvider> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-speech-'));
  const db = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = Object.fromEntries(
    Object.entries(db.store).map(([name, method]) => [
      name,
      async (...args: unknown[]) => (method as (...args: unknown[]) => unknown)(...args),
    ]),
  ) as unknown as SpeechStore & Pick<ConversationStore, 'getMessage'>;
  let requests = 0;
  const provider: SpeechProvider = {
    id: 'limea.minimax',
    async listVoices() {
      return [];
    },
    async synthesize({ onChunk }) {
      requests++;
      const bytes = Uint8Array.of(1, 2, 3);
      onChunk(bytes);
      return bytes;
    },
    async upload() {
      return '1234';
    },
    async clone(input) {
      return { voiceId: input.voiceId };
    },
    ...changes,
  };
  const events: SpeechEvent[] = [];
  const waiters = new Map<string, (event: SpeechEvent) => void>();
  const options = {
    characterForSession: async (sessionId: string) =>
      sessionId === 'speech-other' ? 'test-other' : 'test-character',
    characterExists: async (id: string) => ['test-other', 'test-character'].includes(id),
    store,
    provider,
    readMimoReference: readMimoReferenceAudio,
    dataDirectory: directory,
    resolveCredential: async (value: string) => {
      assert.equal(value, 'encrypted-test-key');
      return 'test-key';
    },
    emit: (event: SpeechEvent) => {
      events.push(event);
      if (event.type !== 'chunk') {
        waiters.get(event.requestId)?.(event);
        waiters.delete(event.requestId);
      }
    },
  };
  let service = createSpeechService(options);
  await service.initialize();
  t.after(async () => {
    await service.dispose();
    db.close();
    await rm(directory, { recursive: true, force: true });
  });
  await service.save({
    config: { ...DEFAULT_SPEECH_CONFIG, enabled: true, voiceId: 'test-voice', autoRead: true },
    expectedRevision: 0,
    credential: 'encrypted-test-key',
  });
  return {
    directory,
    db,
    store,
    options,
    events,
    get service() {
      return service;
    },
    requests: () => requests,
    async restart() {
      await service.dispose();
      service = createSpeechService(options);
      await service.initialize();
    },
    terminal(id: string) {
      const found = events.find((e) => e.requestId === id && e.type !== 'chunk');
      return found ? Promise.resolve(found) : new Promise<SpeechEvent>((r) => waiters.set(id, r));
    },
  };
}

test('合成先记录意图再访问供应商，缓存命中不重复计费，配置不回传密钥', async (t) => {
  const f = await fixture(t, {
    async synthesize(input) {
      const rows = f.db.store.getSpeechTask(first);
      assert.equal(rows?.status, 'running');
      assert.equal(input.apiKey, 'test-key');
      input.onChunk(Uint8Array.of(1, 2, 3));
      return Uint8Array.of(1, 2, 3);
    },
  });
  const first = crypto.randomUUID();
  await f.service.start({ requestId: first, text: '**你好**' });
  const result = await f.terminal(first);
  assert.equal(result.type, 'complete');
  if (result.type !== 'complete') return;
  assert.equal(result.cached, false);
  assert.equal(f.db.store.getSpeechTask(first)?.status, 'succeeded');
  assert.equal((await f.service.audio(result.cacheKey)).base64, 'AQID');
  assert.equal(JSON.stringify(f.service.settings()).includes('encrypted-test-key'), false);
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: '**你好**' });
  assert.deepEqual(await f.terminal(id), {
    requestId: id,
    type: 'complete',
    cached: true,
    cacheKey: result.cacheKey,
  });
});

test('真实数据库缓存跨重启保留，声音参数变化会重新合成', async (t) => {
  const f = await fixture(t);
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: '你好' });
  await f.terminal(id);
  assert.equal(f.requests(), 1);
  await f.restart();
  const cached = crypto.randomUUID();
  await f.service.start({ requestId: cached, text: '你好' });
  assert.deepEqual(await f.terminal(cached), {
    type: 'complete',
    requestId: cached,
    cacheKey: (f.events[1] as { cacheKey: string }).cacheKey,
    cached: true,
  });
  assert.equal(f.requests(), 1);
  await f.service.save({
    config: { ...DEFAULT_SPEECH_CONFIG, enabled: true, voiceId: 'test-voice', pitch: 1 },
    expectedRevision: 1,
  });
  const changed = crypto.randomUUID();
  await f.service.start({ requestId: changed, text: '你好' });
  await f.terminal(changed);
  assert.equal(f.requests(), 2);
});

test('取消不会卡住准入，忽略取消的旧结果不能覆盖后续请求', async (t) => {
  const begun = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<Uint8Array>();
  let calls = 0;
  const f = await fixture(t, {
    async synthesize() {
      if (++calls === 1) {
        begun.resolve();
        return delayed.promise;
      }
      return Uint8Array.of(9);
    },
  });
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: '旧请求' });
  await begun.promise;
  await f.service.cancel(id);
  assert.equal(f.db.store.getSpeechTask(id)?.status, 'cancelled');
  const next = crypto.randomUUID();
  await f.service.start({ requestId: next, text: '新请求' });
  await f.terminal(next);
  delayed.resolve(Uint8Array.of(7));
  await new Promise((r) => setImmediate(r));
  assert.equal(f.db.store.getSpeechTask(id)?.status, 'cancelled');
  assert.equal((await f.store.listSpeechCache()).length, 1);
});

test('重启只核对为未知，不重放遗留请求；设置并发写入有版本校验', async (t) => {
  const f = await fixture(t);
  const id = crypto.randomUUID();
  await f.store.prepareSpeechTask({
    requestId: id,
    kind: 'clone',
    status: 'running',
    input: '{}',
    result: null,
    createdAt: 1,
    updatedAt: 1,
  });
  await f.restart();
  assert.equal(f.db.store.getSpeechTask(id)?.status, 'unknown');
  assert.equal(f.requests(), 0);
  await assert.rejects(f.service.save({ expectedRevision: 0, config: DEFAULT_SPEECH_CONFIG }), {
    code: 'speech-settings-conflict',
  });
  assert.equal(f.service.settings().enabled, true);
});

test('拒绝非最终消息、任意缓存路径和过大上传，不触发付费请求', async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.service.start({
      requestId: crypto.randomUUID(),
      text: '伪造',
      sessionId: 'missing',
      messageId: 'missing',
    }),
    { code: 'speech-message-unavailable' },
  );
  await assert.rejects(f.service.audio('../secret'), { code: 'speech-invalid-input' });
  const path = join(f.directory, 'voice.wav');
  await writeFile(path, Buffer.alloc(20 * 1024 * 1024 + 1));
  await assert.rejects(f.service.upload(path), { code: 'speech-reference-invalid' });
  assert.equal(f.requests(), 0);
});

test('缓存内容被改坏时明确报错，启动清除无索引临时文件而保留其他文件', async (t) => {
  const f = await fixture(t);
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: '你好' });
  const event = await f.terminal(id);
  assert.equal(event.type, 'complete');
  if (event.type !== 'complete') return;
  const directory = join(f.directory, 'speech-audio');
  await writeFile(join(directory, event.cacheKey + '.mp3'), Uint8Array.of(1));
  await assert.rejects(f.service.audio(event.cacheKey), { code: 'speech-cache-invalid' });
  const orphan = 'a'.repeat(64) + '.' + crypto.randomUUID() + '.partial';
  await writeFile(join(directory, orphan), 'leftover');
  await writeFile(join(directory, 'keep.txt'), 'keep');
  await f.restart();
  assert.equal((await readdir(directory)).includes(orphan), false);
  assert.equal(await readFile(join(directory, 'keep.txt'), 'utf8'), 'keep');
});

test('消息朗读从数据库提取最终答复，同一消息不会重复自动合成', async (t) => {
  const spoken: string[] = [];
  const f = await fixture(t, {
    async synthesize(input) {
      spoken.push(input.text);
      return Uint8Array.of(1);
    },
  });
  const profileId = crypto.randomUUID();
  let view = await f.service.channels();
  view = await f.service.saveChannel(
    {
      expectedRevision: view.revision,
      providerId: 'limea.minimax',
      enabled: true,
      autoRead: true,
      streaming: true,
      options: view.channels[0]!.configuration.options,
      secrets: {},
      profile: { profileId, name: '测试音色' },
    },
    {},
  );
  await f.service.profileCommand({
    type: 'bind',
    expectedRevision: view.revision,
    characterId: 'test-character',
    profileId,
  });
  f.db.store.beginRun({
    sessionId: 'speech-session',
    createSession: true,
    runId: 'speech-run',
    requestKey: 'speech-request',
    inputMessageId: 'speech-user',
    outputMessageId: 'speech-answer',
    content: '测试',
  });
  f.db.store.finishRun({
    runId: 'speech-run',
    revision: 1,
    status: 'completed',
    parts: [
      {
        partId: 'reason',
        kind: 'reasoning',
        ordinal: 0,
        text: '不能朗读的思考',
        state: 'complete',
        startedAt: 1,
        endedAt: 2,
      },
      {
        partId: 'answer',
        kind: 'text',
        ordinal: 1,
        text: '**最终答复**\n\n~~~js\ncode()\n~~~',
        state: 'complete',
        startedAt: 3,
        endedAt: 4,
      },
    ],
  });
  const requestId = crypto.randomUUID();
  const input = {
    requestId,
    text: '篡改的界面文字',
    sessionId: 'speech-session',
    messageId: 'speech-answer',
    automatic: true,
  };
  await f.service.start(input, { nickname: 'Alex', replyLanguage: 'en-US' });
  await f.terminal(requestId);
  assert.equal(spoken.length, 1);
  assert.match(spoken[0], /最终答复/);
  assert.match(spoken[0], /Alex, please see the JavaScript code block below/);
  assert.doesNotMatch(spoken[0], /思考|篡改/);
  await f.restart();
  await assert.rejects(
    f.service.start({ ...input, requestId: crypto.randomUUID() }),
    (error: unknown) =>
      Boolean(
        error &&
        typeof error === 'object' &&
        'detail' in error &&
        (error.detail as { code: string }).code === 'speech-request-exists',
      ),
  );
  assert.equal(spoken.length, 1);
  const manual = crypto.randomUUID();
  await f.service.start(
    { ...input, requestId: manual, automatic: false },
    { nickname: 'Alex', replyLanguage: 'en-US' },
  );
  assert.equal((await f.terminal(manual)).type, 'complete');
  assert.equal(spoken.length, 1, '手动读取复用已经生成的缓存');

  const manualId = crypto.randomUUID();
  await f.service.start(
    { ...input, requestId: manualId, automatic: false },
    { nickname: '', replyLanguage: 'auto' },
  );
  assert.equal((await f.terminal(manualId)).type, 'complete');
  assert.deepEqual(spoken.slice(1), ['最终答复。 请查看下面的 JavaScript 代码块。']);
});

test('按段朗读允许消息仍在生成，只读取已完成的正文段且每段至多自动准入一次', async (t) => {
  const spoken: string[] = [];
  const f = await fixture(t, {
    async synthesize(input) {
      spoken.push(input.text);
      return Uint8Array.of(1);
    },
  });
  const profileId = crypto.randomUUID();
  let view = await f.service.channels();
  view = await f.service.saveChannel(
    {
      expectedRevision: view.revision,
      providerId: 'limea.minimax',
      enabled: true,
      autoRead: true,
      streaming: true,
      options: view.channels[0]!.configuration.options,
      secrets: {},
      profile: { profileId, name: '测试音色' },
    },
    {},
  );
  await f.service.profileCommand({
    type: 'bind',
    expectedRevision: view.revision,
    characterId: 'test-character',
    profileId,
  });
  f.db.store.beginRun({
    sessionId: 'speech-session',
    createSession: true,
    runId: 'part-run',
    requestKey: 'part-request',
    inputMessageId: 'part-user',
    outputMessageId: 'part-answer',
    content: '测试',
  });
  const base = { kind: 'text' as const, startedAt: 1 };
  f.db.store.saveOutput({
    runId: 'part-run',
    revision: 1,
    parts: [
      {
        ...base,
        partId: 'think',
        kind: 'reasoning',
        ordinal: 0,
        text: '思考',
        state: 'complete',
        endedAt: 2,
      },
      { ...base, partId: 'first', ordinal: 1, text: '工具前的正文', state: 'complete', endedAt: 3 },
      { ...base, partId: 'live', ordinal: 2, text: '还在生成', state: 'streaming', endedAt: null },
    ],
  });
  const message = { text: '界面文字', sessionId: 'speech-session', messageId: 'part-answer' };
  const bad = (code: string) => (error: unknown) =>
    Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code: string }).code === code,
    );
  await assert.rejects(
    f.service.start({ ...message, partId: 'think', requestId: crypto.randomUUID() }),
    bad('speech-message-unavailable'),
  );
  await assert.rejects(
    f.service.start({ ...message, partId: 'live', requestId: crypto.randomUUID() }),
    bad('speech-message-unavailable'),
  );
  await assert.rejects(
    f.service.start({ ...message, partId: 'missing', requestId: crypto.randomUUID() }),
    bad('speech-message-unavailable'),
  );
  await assert.rejects(
    f.service.start({ text: '无消息', partId: 'first', requestId: crypto.randomUUID() }),
  );
  await assert.rejects(
    f.service.start({ ...message, requestId: crypto.randomUUID() }),
    bad('speech-message-unavailable'),
    '未指定段落时仍要求整条消息已完成',
  );
  const first = crypto.randomUUID();
  await f.service.start({ ...message, partId: 'first', automatic: true, requestId: first });
  assert.equal((await f.terminal(first)).type, 'complete');
  assert.deepEqual(spoken, ['工具前的正文。']);
  await assert.rejects(
    f.service.start({
      ...message,
      partId: 'first',
      automatic: true,
      requestId: crypto.randomUUID(),
    }),
    (error: unknown) =>
      (error as { detail?: { code?: string } }).detail?.code === 'speech-request-exists',
  );
  assert.equal(spoken.length, 1);

  // 分块仍在流式输出时进入短暂等待窗口；窗口内取消必须立即中止，不发起合成也不占用自动准入名额。
  const cancelledId = crypto.randomUUID();
  const waiting = f.service.start({
    ...message,
    partId: 'live',
    automatic: true,
    requestId: cancelledId,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  await f.service.cancel(cancelledId);
  await assert.rejects(waiting, bad('speech-cancelled'));
  f.db.store.saveOutput({
    runId: 'part-run',
    revision: 2,
    parts: [
      {
        ...base,
        partId: 'think',
        kind: 'reasoning',
        ordinal: 0,
        text: '思考',
        state: 'complete',
        endedAt: 2,
      },
      { ...base, partId: 'first', ordinal: 1, text: '工具前的正文', state: 'complete', endedAt: 3 },
      {
        ...base,
        partId: 'live',
        ordinal: 2,
        text: '还在生成，刚落盘的正文',
        state: 'complete',
        endedAt: 4,
      },
      { ...base, partId: 'divider', ordinal: 3, text: '---', state: 'complete', endedAt: 5 },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(spoken.length, 1, '已取消的等待请求在落盘后不会补发合成');

  const retryLive = crypto.randomUUID();
  await f.service.start({ ...message, partId: 'live', automatic: true, requestId: retryLive });
  assert.equal((await f.terminal(retryLive)).type, 'complete');
  assert.deepEqual(spoken, ['工具前的正文。', '还在生成，刚落盘的正文。']);

  // 转换后没有可读正文的自动分块静默取消，不报错。
  const dividerId = crypto.randomUUID();
  const dividerDone = f.terminal(dividerId);
  await f.service.start({ ...message, partId: 'divider', automatic: true, requestId: dividerId });
  assert.equal((await dividerDone).type, 'cancelled');
  assert.equal(spoken.length, 2);
});

test('拒绝同事内部回执与本地命令消息，群聊已发布回复合并全部正文分块朗读', async (t) => {
  const spoken: string[] = [];
  const f = await fixture(t, {
    async synthesize(input) {
      spoken.push(input.text);
      return Uint8Array.of(1);
    },
  });
  const profileId = crypto.randomUUID();
  let view = await f.service.channels();
  view = await f.service.saveChannel(
    {
      expectedRevision: view.revision,
      providerId: 'limea.minimax',
      enabled: true,
      autoRead: true,
      streaming: true,
      options: view.channels[0]!.configuration.options,
      secrets: {},
      profile: { profileId, name: '群成员音色' },
    },
    {},
  );
  await f.service.profileCommand({
    type: 'bind',
    expectedRevision: view.revision,
    characterId: 'test-character',
    profileId,
  });

  // 同事内部普通来信处理轮次（teamReceiptOnly）在私聊界面不可见，后台拒绝朗读。
  f.db.store.beginRun({
    sessionId: 'team-dm-member',
    createSession: true,
    runId: 'receipt-run',
    requestKey: 'receipt-key',
    inputMessageId: teamNoticeInputId('exec-1'),
    outputMessageId: 'receipt-answer',
    content: '内部来信',
  });
  f.db.store.finishRun({
    runId: 'receipt-run',
    revision: 1,
    status: 'completed',
    parts: [
      {
        partId: 'receipt-p0',
        kind: 'text',
        ordinal: 0,
        text: '内部处理内容',
        state: 'complete',
        startedAt: 1,
        endedAt: 2,
      },
    ],
  });
  await assert.rejects(
    f.service.start({
      requestId: crypto.randomUUID(),
      text: '内部处理内容',
      sessionId: 'team-dm-member',
      messageId: 'receipt-answer',
      partId: 'receipt-p0',
      automatic: true,
    }),
    (error: unknown) => (error as { code?: string }).code === 'speech-message-unavailable',
  );

  // 本地命令状态消息（command.modelVisible === false）不作为助手答复朗读。
  f.db.store.createSession({ sessionId: 'main-session', title: '主会话' });
  const acceptedCmd = f.db.store.acceptConversationCommand({
    requestKey: 'compact-cmd',
    sourceSessionId: 'main-session',
    command: 'compact',
    content: '',
  });
  const cmd = f.db.store.prepareConversationCommandTarget({
    requestKey: acceptedCmd.requestKey,
    attempt: acceptedCmd.attempt,
  });
  f.db.store.beginRun({
    sessionId: 'main-session',
    runId: 'compact-run',
    requestKey: cmd.runRequestKey,
    inputMessageId: 'compact-in',
    outputMessageId: 'compact-out',
    content: '',
    conversationCommand: { requestKey: cmd.requestKey, attempt: cmd.attempt },
  });
  f.db.store.finishRun({
    runId: 'compact-run',
    revision: 1,
    status: 'completed',
    content: '上下文已压缩',
  });
  await assert.rejects(
    f.service.start({
      requestId: crypto.randomUUID(),
      text: '上下文已压缩',
      sessionId: 'main-session',
      messageId: 'compact-out',
      automatic: true,
    }),
    (error: unknown) => (error as { code?: string }).code === 'speech-message-unavailable',
  );

  // 部门群聊会话：即使尾部是工具调用且包含多段正文，仍按已发布气泡完整朗读正文。
  f.db.store.initializeCharacterLibrary(
    [BLANK_CHARACTER_ID, 'test-character'].map((characterId) => ({
      summary: {
        characterId,
        revision: 1,
        name: characterId,
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: false,
      },
      runtime: { soul: '', worldbook: [] },
      archive: new Uint8Array(),
    })),
  );
  f.db.store.teamRoster({
    op: 'initialize',
    memberIds: ['test-character'],
    assistantMemberId: null,
  });
  f.db.store.teamGroupCommand({
    op: 'initialize',
    departments: [{ id: 'room:1', name: '测试群', createdAt: 1, memberIds: ['test-character'] }],
  });
  f.db.store.teamGroupCommand({
    op: 'send',
    roomId: 'room:1',
    requestKey: crypto.randomUUID(),
    text: '群提问',
    audience: { kind: 'members', memberIds: ['test-character'] },
  });
  const claim = f.db.store.claimTeamGroupReply('room:1')!;
  f.db.store.beginRun({
    teamGroupReply: {
      replyId: claim.replyId,
      attempt: claim.attempt,
      generation: claim.generation,
    },
    sessionId: claim.sessionId,
    createSession: true,
    characterId: claim.characterId,
    conversationMode: 'chat',
    runId: 'group-run',
    requestKey: claim.requestKey,
    inputMessageId: 'group-in',
    outputMessageId: 'group-out',
    content: claim.content,
  });
  f.db.store.beginModelStep({ runId: 'group-run', stepId: 'step-1', ordinal: 0 });
  const preamble = {
    partId: 'group-p0',
    kind: 'text' as const,
    ordinal: 0,
    text: '我已安排好跟进计划',
    state: 'complete' as const,
    startedAt: 1,
    endedAt: 2,
  };
  const toolPart = {
    partId: 'group-tool-part',
    kind: 'tool' as const,
    ordinal: 1,
    text: '{}',
    state: 'streaming' as const,
    startedAt: 3,
    endedAt: null,
    tool: {
      executionId: 'group-exec',
      stepId: 'step-1',
      callId: 'call-1',
      name: 'GroupSchedule' as const,
      status: 'input-streaming' as const,
      inputText: '{}',
      startedAt: null,
      finishedAt: null,
    },
  };
  f.db.store.beginTool({
    name: 'GroupSchedule',
    executionId: 'group-exec',
    runId: 'group-run',
    stepId: 'step-1',
    callId: 'call-1',
    messageId: 'group-out',
    partId: 'group-tool-part',
    ordinal: 1,
    revision: 1,
    parts: [preamble, toolPart],
  });
  f.db.store.finishModelStep('step-1');
  f.db.store.queueTool({ executionId: 'group-exec', errorCode: 'tool-failed' });
  f.db.store.finishRun({
    runId: 'group-run',
    revision: 2,
    status: 'completed',
    parts: [
      preamble,
      {
        ...toolPart,
        state: 'complete',
        endedAt: 4,
        tool: {
          ...toolPart.tool,
          status: 'failed',
          finishedAt: 4,
          errorMessage: '略',
          errorCode: 'tool-failed',
        },
      },
    ],
  });
  const groupReq = crypto.randomUUID();
  await f.service.start({
    requestId: groupReq,
    text: '占位',
    sessionId: claim.sessionId,
    messageId: 'group-out',
    automatic: true,
  });
  assert.equal((await f.terminal(groupReq)).type, 'complete');
  assert.deepEqual(spoken, ['我已安排好跟进计划。']);
});

test('角色只使用绑定的音色档案，未绑定、删除和重启均不回退到其他声音', async (t) => {
  const voices: string[] = [];
  const f = await fixture(t, {
    async synthesize(input) {
      voices.push(input.config.voiceId);
      return Uint8Array.of(1);
    },
  });
  for (const [sessionId, suffix] of [
    ['speech-session', 'a'],
    ['speech-other', 'b'],
  ]) {
    f.db.store.beginRun({
      sessionId: sessionId!,
      createSession: true,
      runId: `profile-run-${suffix}`,
      requestKey: `profile-key-${suffix}`,
      inputMessageId: `profile-input-${suffix}`,
      outputMessageId: `profile-output-${suffix}`,
      content: '测试',
    });
    f.db.store.finishRun({
      runId: `profile-run-${suffix}`,
      revision: 1,
      status: 'completed',
      content: '角色答复',
    });
  }
  const message = { text: '界面文本', sessionId: 'speech-session', messageId: 'profile-output-a' };
  await assert.rejects(f.service.start({ ...message, requestId: crypto.randomUUID() }), {
    code: 'speech-character-unbound',
  });
  const skipped = crypto.randomUUID();
  await f.service.start({ ...message, automatic: true, requestId: skipped });
  assert.equal((await f.terminal(skipped)).type, 'cancelled');
  assert.deepEqual(voices, []);
  let view = await f.service.channels();
  const first = crypto.randomUUID(),
    second = crypto.randomUUID();
  for (const [profileId, voiceId, name] of [
    [first, 'cyrene01', '昔涟'],
    [second, 'limia02', '小柠'],
  ]) {
    view = await f.service.saveChannel(
      {
        expectedRevision: view.revision,
        providerId: 'limea.minimax',
        enabled: true,
        autoRead: true,
        streaming: false,
        options: { ...view.channels[0]!.configuration.options, voiceId: voiceId! },
        secrets: {},
        profile: { profileId: profileId!, name: name! },
      },
      {},
    );
  }
  view = await f.service.profileCommand({
    type: 'bind',
    expectedRevision: view.revision,
    characterId: 'test-character',
    profileId: first,
  });
  await f.service.profileCommand({
    type: 'bind',
    expectedRevision: view.revision,
    characterId: 'test-other',
    profileId: second,
  });
  await f.restart();
  for (const [sessionId, messageId] of [
    ['speech-session', 'profile-output-a'],
    ['speech-other', 'profile-output-b'],
  ]) {
    const requestId = crypto.randomUUID();
    await f.service.start({
      text: '答复',
      sessionId: sessionId!,
      messageId: messageId!,
      requestId,
    });
    assert.equal((await f.terminal(requestId)).type, 'complete');
  }
  assert.deepEqual(voices, ['cyrene01', 'limia02']);
  view = await f.service.channels();
  const originalProfile = view.profiles.find((profile) => profile.profileId === first)!;
  view = await f.service.saveChannel(
    {
      expectedRevision: view.revision,
      providerId: originalProfile.providerId,
      enabled: true,
      autoRead: true,
      streaming: false,
      options: originalProfile.options,
      secrets: {},
      profile: { profileId: first, name: '昔涟（重命名）' },
    },
    {},
  );
  assert.equal(view.characterBindings['test-character'], first);
  const replay = crypto.randomUUID();
  await f.service.start({ ...message, requestId: replay });
  assert.equal((await f.terminal(replay)).type, 'complete');
  assert.deepEqual(voices, ['cyrene01', 'limia02'], '重命名档案不重复调用供应商');
  const beforePreferences = structuredClone(view.profiles);
  view = await f.service.savePreferences({
    expectedRevision: view.revision,
    enabled: false,
    autoRead: true,
    streaming: false,
  });
  await assert.rejects(f.service.start({ ...message, requestId: crypto.randomUUID() }), {
    code: 'speech-disabled',
  });
  view = await f.service.savePreferences({
    expectedRevision: view.revision,
    enabled: true,
    autoRead: false,
    streaming: false,
  });
  await assert.rejects(
    f.service.start({ ...message, requestId: crypto.randomUUID(), automatic: true }),
    { code: 'speech-disabled' },
  );
  assert.deepEqual(view.profiles, beforePreferences, '全局行为设置不改写音色档案');
  await assert.rejects(
    f.service.start({ ...message, profileId: second, requestId: crypto.randomUUID() }),
    { code: 'speech-invalid-input' },
  );
  view = await f.service.channels();
  view = await f.service.profileCommand({
    type: 'delete',
    expectedRevision: view.revision,
    profileId: first,
  });
  await assert.rejects(f.service.start({ ...message, requestId: crypto.randomUUID() }), {
    code: 'speech-profile-unavailable',
  });
  assert.deepEqual(voices, ['cyrene01', 'limia02']);
  view = await f.service.profileCommand({
    type: 'bind',
    expectedRevision: view.revision,
    characterId: 'test-other',
    profileId: null,
  });
  assert.equal(view.characterBindings['test-other'], undefined);
  await assert.rejects(
    f.service.profileCommand({
      type: 'bind',
      expectedRevision: view.revision - 1,
      characterId: 'test-character',
      profileId: second,
    }),
    { code: 'speech-settings-conflict' },
  );
});

test('运行中保存新设置不改变当前请求，后续请求使用新声音参数', async (t) => {
  const begun = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<Uint8Array>();
  const snapshots: number[] = [];
  const f = await fixture(t, {
    async synthesize(input) {
      snapshots.push(input.config.pitch);
      if (snapshots.length === 1) {
        begun.resolve();
        return finish.promise;
      }
      return Uint8Array.of(2);
    },
  });
  const id = crypto.randomUUID();
  await f.service.start({ requestId: id, text: '正在读' });
  await begun.promise;
  await f.service.save({
    expectedRevision: 1,
    config: { ...DEFAULT_SPEECH_CONFIG, enabled: true, voiceId: 'test-voice', pitch: 2 },
  });
  finish.resolve(Uint8Array.of(1));
  await f.terminal(id);
  const next = crypto.randomUUID();
  await f.service.start({ requestId: next, text: '接下来' });
  await f.terminal(next);
  assert.deepEqual(snapshots, [0, 2]);
});

test('音色查询全量入库，打开和重启只读数据库，不触发供应商请求', async (t) => {
  let lists = 0;
  const f = await fixture(t, {
    async listVoices() {
      lists++;
      return [sampleVoice('voice-a', '音色 A')];
    },
  });
  assert.equal((await f.service.getVoices()).refreshedAt, null);
  const catalog = await f.service.refreshVoices();
  assert.equal(lists, 1);
  assert.equal(catalog.voices[0].voiceId, 'voice-a');
  assert.ok(catalog.refreshedAt);
  await f.restart();
  assert.deepEqual(await f.service.getVoices(), catalog);
  assert.equal(lists, 1);
  assert.equal(f.requests(), 0);
  const json = JSON.stringify(catalog);
  assert.doesNotMatch(json, /encrypted-test-key|test-key|credentialScope/);
});

test('刷新失败保留旧列表，移除音色只标记不可用且不更改已选 ID', async (t) => {
  let result: SpeechVoice[] = [sampleVoice('voice-a')];
  let fail = false;
  const f = await fixture(t, {
    async listVoices() {
      if (fail) throw new Error('network failed');
      return result;
    },
  });
  const original = await f.service.refreshVoices();
  fail = true;
  await assert.rejects(f.service.refreshVoices());
  assert.deepEqual(await f.service.getVoices(), original);
  fail = false;
  result = [];
  assert.deepEqual((await f.service.refreshVoices()).voices, []);
  assert.equal(f.service.settings().voiceId, 'test-voice');
  const reader = new DatabaseSync(join(f.directory, 'limea.sqlite'), { readOnly: true });
  try {
    assert.equal(
      reader.prepare('SELECT available FROM speech_voices WHERE voice_id=?').get('voice-a')?.[
        'available'
      ],
      0,
    );
  } finally {
    reader.close();
  }
});

test('凭据切换隔离私人列表，查询中变更配置不会覆盖原有快照', async (t) => {
  const delayed = Promise.withResolvers<SpeechVoice[]>();
  const begun = Promise.withResolvers<void>();
  let calls = 0;
  const f = await fixture(t, {
    async listVoices() {
      if (++calls === 1) return [sampleVoice('private-old')];
      begun.resolve();
      return delayed.promise;
    },
  });
  const original = await f.service.refreshVoices();
  const query = f.service.refreshVoices();
  await begun.promise;
  const config = { ...DEFAULT_SPEECH_CONFIG, enabled: true, voiceId: 'test-voice' };
  await f.service.save({ expectedRevision: 1, config, credential: 'another-encrypted-key' });
  assert.deepEqual((await f.service.getVoices()).voices, []);
  delayed.resolve([sampleVoice('must-not-overwrite')]);
  await assert.rejects(query, { code: 'speech-settings-conflict' });
  await f.service.save({ expectedRevision: 2, config, credential: 'encrypted-test-key' });
  assert.deepEqual(await f.service.getVoices(), original);
});

test('查询结果先校验再原子替换，重复标识不会清空旧列表', async (t) => {
  let voices = [sampleVoice('voice-a')];
  const f = await fixture(t, {
    async listVoices() {
      return voices;
    },
  });
  const original = await f.service.refreshVoices();
  voices = [sampleVoice('duplicate'), sampleVoice('duplicate')];
  await assert.rejects(f.service.refreshVoices());
  assert.deepEqual(await f.service.getVoices(), original);
});

test('取消读取能释放查询，即使供应商忽略取消也不写入晚到结果', async (t) => {
  const delayed = Promise.withResolvers<SpeechVoice[]>();
  const begun = Promise.withResolvers<void>();
  let calls = 0;
  const f = await fixture(t, {
    async listVoices() {
      if (++calls === 1) return [sampleVoice('keep')];
      begun.resolve();
      return delayed.promise;
    },
  });
  const original = await f.service.refreshVoices();
  const query = f.service.refreshVoices();
  void query.catch(() => {});
  await begun.promise;
  const shared = f.service.refreshVoices();
  void shared.catch(() => {});
  await new Promise((r) => setImmediate(r));
  await f.service.cancel();
  await assert.rejects(query, { code: 'speech-cancelled' });
  await assert.rejects(shared, { code: 'speech-cancelled' });
  delayed.resolve([sampleVoice('late')]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await f.service.getVoices(), original);
});
