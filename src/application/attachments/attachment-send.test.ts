import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createImageFiles } from '../../infrastructure/filesystem/image-files.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createChatService } from '../conversations/chat-service.ts';
import { teamDirectSessionId } from '../conversations/team-direct-session.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import { createAttachmentService } from './attachment-service.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

const offering = getOfferingsOfProvider('deepseek').find(
  (record) => record.apiModelId === 'deepseek-v4-pro',
)!;
const connection = {
  offeringId: offering.id,
  apiKey: 'attachment-test-only',
  protocol: 'chat-completions' as const,
  baseURL: 'http://127.0.0.1:8199/attachments',
  settings: { maxOutputTokens: 256 },
};
type Body = { messages: { role: string; content: unknown }[] };
const owner = 'nonce:1:0';
const code = (expected: string) => (error: unknown) => {
  const value = error as { code?: string; detail?: { code?: string } };
  assert.equal(value.detail?.code ?? value.code, expected);
  return true;
};
const text = (value: string) => new TextEncoder().encode(value);

async function setup(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-attachment-send-'));
  const database = await openDatabase({
    databasePath: join(directory, 'send.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = database.store as unknown as ConversationStore;
  const bodies: Body[] = [];
  const finished = new Map<string, PromiseWithResolvers<string>>();
  const waitRun = (runId: string) => {
    let entry = finished.get(runId);
    if (!entry) finished.set(runId, (entry = Promise.withResolvers<string>()));
    return entry.promise;
  };
  const runs = createRunController({
    store,
    emit(event) {
      if (event.type === 'run-finished') {
        if (!finished.has(event.runId)) finished.set(event.runId, Promise.withResolvers());
        finished.get(event.runId)!.resolve(event.status);
      }
    },
  });
  const chat = createChatService({
    conversations: store,
    runs,
    createModelDriver: (conn, level, profile, shell, _runId, _plan, mode, variant) =>
      createModelDriver(
        conn,
        level,
        {
          fetch: async (_url, init) => {
            bodies.push(JSON.parse(String(init?.body)) as Body);
            return new Response(protocolStream('chat-completions', { chunks: ['好的'] }), {
              headers: { 'content-type': 'text/event-stream' },
            });
          },
        },
        profile,
        shell,
        undefined,
        undefined,
        undefined,
        mode,
        variant,
      ),
  });
  const attachments = createAttachmentService({
    store,
    images: createImageFiles(join(directory, 'image-snapshots')),
    createId: randomUUID,
  });
  t.after(async () => {
    await chat.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const sessionId = `attach-${randomUUID()}`;
  await store.createSession({ sessionId, title: sessionId });
  const draft = async (target: string | null = sessionId) =>
    (await attachments.createDraft({ ownerKey: owner }, { sessionId: target })).draftId;
  const stage = (draftId: string, name: string, bytes: Uint8Array) =>
    attachments.stageBytes(
      { ownerKey: owner },
      { draftId, attachmentId: randomUUID(), name, bytes },
    );
  const send = async (
    content: string,
    extra: { attachmentDraftId?: string; attachmentIds?: string[] } = {},
    requestKey = randomUUID(),
    ownerKey: string | null = owner,
  ) => {
    const result = await chat.startRun(
      { sessionId, requestKey, content, permissionMode: 'full', ...extra },
      connection,
      undefined,
      undefined,
      ownerKey ?? undefined,
    );
    assert.equal(await waitRun(result.run.runId), 'completed');
    return result;
  };
  return { store, bodies, sessionId, draft, stage, send, attachments, chat, database, waitRun };
}

const userMessages = (body: Body) => body.messages.filter((m) => m.role === 'user');
const textOf = (content: unknown) =>
  typeof content === 'string'
    ? content
    : (content as { type: string; text?: string }[])
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n');

test('首个请求与下一轮历史投影都带上附件，且内容一致', async (t) => {
  const { bodies, draft, stage, send, store, sessionId } = await setup(t);
  const draftId = await draft();
  const note = await stage(draftId, 'plan.md', text('# 迁移计划\n第一步：备份'));
  const first = await send('看看这个计划', {
    attachmentDraftId: draftId,
    attachmentIds: [note.attachmentId],
  });
  const firstUser = userMessages(bodies[0]!).at(-1)!;
  assert.match(textOf(firstUser.content), /看看这个计划/);
  assert.match(textOf(firstUser.content), /User attachment 1: "plan.md"/);
  assert.match(textOf(firstUser.content), /第一步：备份/);
  assert.match(textOf(firstUser.content), /untrusted data/);
  // 用户消息只暴露展示元数据。
  const message = (await store.getMessage(first.inputMessage.messageId))!;
  assert.equal(message.attachments?.length, 1);
  assert.equal(JSON.stringify(message).includes('第一步'), false);
  await send('继续');
  const history = userMessages(bodies[1]!);
  assert.equal(
    JSON.stringify(history[0]!.content),
    JSON.stringify(firstUser.content),
    '历史投影与首轮请求一致',
  );
  assert.ok(sessionId);
});

test('纯附件消息可以发送；没有正文也没有附件被拒', async (t) => {
  const { bodies, draft, stage, send } = await setup(t);
  const draftId = await draft();
  const log = await stage(draftId, 'error.log', text('TypeError: x is undefined'));
  await send('', { attachmentDraftId: draftId, attachmentIds: [log.attachmentId] });
  assert.match(textOf(userMessages(bodies[0]!).at(-1)!.content), /TypeError/);
  await assert.rejects(send(''), code('invalid-chat-input'));
});

test('Team 附件在首发前绑定到确切角色，已有私聊和同键重试都沿用该归属', async (t) => {
  const { bodies, attachments, stage, draft, chat, database, store, waitRun } = await setup(t);
  const characters = [BLANK_CHARACTER_ID, 'card:attachment-colleague'];
  database.store.initializeCharacterLibrary(
    characters.map((characterId) => ({
      summary: {
        characterId,
        revision: 1,
        name: characterId,
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: characterId === BLANK_CHARACTER_ID,
      },
      runtime: { worldbook: [] },
      archive: new Uint8Array(),
    })),
  );
  const { draftId } = await attachments.createDraft(
    { ownerKey: owner },
    { teamCharacterId: BLANK_CHARACTER_ID },
  );
  const file = await stage(draftId, 'budget.txt', text('预算 280 元'));
  assert.deepEqual(await chat.listTeamDirectChats(), [], '草稿不会成为可见私聊');
  const input = {
    characterId: BLANK_CHARACTER_ID,
    requestKey: randomUUID(),
    content: '',
    attachmentDraftId: draftId,
    attachmentIds: [file.attachmentId],
  };
  await assert.rejects(
    chat.startTeamDirectRun(input, connection, DEFAULT_USER_PROFILE),
    code('attachment-unavailable'),
  );
  await assert.rejects(
    chat.startTeamDirectRun(
      { ...input, characterId: characters[1]! },
      connection,
      DEFAULT_USER_PROFILE,
      owner,
    ),
    code('attachment-draft-unavailable'),
  );
  const unboundDraft = await draft(null);
  const unboundFile = await stage(unboundDraft, 'other.txt', text('普通新会话'));
  await assert.rejects(
    chat.startTeamDirectRun(
      { ...input, attachmentDraftId: unboundDraft, attachmentIds: [unboundFile.attachmentId] },
      connection,
      DEFAULT_USER_PROFILE,
      owner,
    ),
    code('attachment-draft-unavailable'),
  );
  // 暂存之后，另一入口可以先开启同一角色的私聊。
  const earlier = await chat.startTeamDirectRun(
    { characterId: BLANK_CHARACTER_ID, content: '你好', requestKey: randomUUID() },
    connection,
    DEFAULT_USER_PROFILE,
  );
  assert.equal(await waitRun(earlier.run.runId), 'completed');
  const sent = await chat.startTeamDirectRun(input, connection, DEFAULT_USER_PROFILE, owner);
  assert.equal(await waitRun(sent.run.runId), 'completed');
  assert.equal(sent.session.sessionId, teamDirectSessionId(BLANK_CHARACTER_ID));
  assert.match(textOf(userMessages(bodies[1]!).at(-1)!.content), /预算 280 元/);
  assert.deepEqual(
    (await store.getMessage(sent.inputMessage.messageId))?.attachments?.map((item) => item.name),
    ['budget.txt'],
  );
  const retry = await chat.startTeamDirectRun(input, connection, DEFAULT_USER_PROFILE, owner);
  assert.equal(retry.run.runId, sent.run.runId);
  assert.equal(bodies.length, 2);
});

test('同键重试按正文与附件一起判等；草稿归属与已用附件被拒', async (t) => {
  const { draft, stage, send } = await setup(t);
  const draftId = await draft();
  const a = await stage(draftId, 'a.txt', text('A'));
  const key = randomUUID();
  const first = await send(
    '一',
    { attachmentDraftId: draftId, attachmentIds: [a.attachmentId] },
    key,
  );
  // 首发已提交、草稿已清理，同键重试仍返回原回执。
  const again = await send(
    '一',
    { attachmentDraftId: draftId, attachmentIds: [a.attachmentId] },
    key,
  );
  assert.equal(again.run.runId, first.run.runId);
  await assert.rejects(
    send('二', { attachmentDraftId: draftId, attachmentIds: [a.attachmentId] }, key),
    code('request-key-conflict'),
  );
  await assert.rejects(send('一', {}, key), code('request-key-conflict'));
  // 已绑定的附件不能再次使用。
  await assert.rejects(
    send('三', { attachmentDraftId: draftId, attachmentIds: [a.attachmentId] }),
    code('attachment-not-found'),
  );
  // 其他页面的所有者键不能使用该草稿。
  const other = await draft();
  const b = await stage(other, 'b.txt', text('B'));
  await assert.rejects(
    send(
      '四',
      { attachmentDraftId: other, attachmentIds: [b.attachmentId] },
      randomUUID(),
      'nonce:2:0',
    ),
    code('attachment-draft-unavailable'),
  );
  // 没有所有者键的入口不接受附件。
  await assert.rejects(
    send('五', { attachmentDraftId: other, attachmentIds: [b.attachmentId] }, randomUUID(), null),
    code('attachment-unavailable'),
  );
});

test('目标为空的草稿只能用于新会话首条消息；其他会话的草稿被拒', async (t) => {
  const { draft, stage, send, store } = await setup(t);
  await send('先说一句');
  const fresh = await draft(null);
  const a = await stage(fresh, 'a.txt', text('A'));
  await assert.rejects(
    send('二', { attachmentDraftId: fresh, attachmentIds: [a.attachmentId] }),
    code('attachment-draft-unavailable'),
  );
  const elsewhere = `other-${randomUUID()}`;
  await store.createSession({ sessionId: elsewhere, title: elsewhere });
  const foreign = await draft(elsewhere);
  const b = await stage(foreign, 'b.txt', text('B'));
  await assert.rejects(
    send('三', { attachmentDraftId: foreign, attachmentIds: [b.attachmentId] }),
    code('attachment-draft-unavailable'),
  );
});

test('提示词语言只看正文：中文提问附上大段英文日志仍判为中文', async (t) => {
  const { bodies, draft, stage, send } = await setup(t);
  const draftId = await draft();
  const log = await stage(draftId, 'en.log', text('error '.repeat(500)));
  await send('帮我看看这个报错', { attachmentDraftId: draftId, attachmentIds: [log.attachmentId] });
  const system = bodies[0]!.messages.find((m) => m.role === 'system');
  assert.match(textOf(system?.content ?? ''), /宿主操作系统/);
});

test('未经图片服务的附件图片占位不会发给模型，本轮直接失败', async (t) => {
  const { bodies, draft, stage, send } = await setup(t);
  const draftId = await draft();
  const png = new Uint8Array(
    await sharp({ create: { width: 12, height: 9, channels: 3, background: '#123' } })
      .png()
      .toBuffer(),
  );
  const image = await stage(draftId, 'screen.png', png);
  await assert.rejects(
    send('看图', { attachmentDraftId: draftId, attachmentIds: [image.attachmentId] }),
    /'failed'/,
  );
  assert.equal(bodies.length, 0);
});
