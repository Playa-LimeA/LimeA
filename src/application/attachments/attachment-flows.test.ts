import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createImageFiles } from '../../infrastructure/filesystem/image-files.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createChatService } from '../conversations/chat-service.ts';
import { createSessionInputService } from '../conversations/session-input-service.ts';
import { createAttachmentService } from './attachment-service.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

const offering = getOfferingsOfProvider('deepseek').find(
  (record) => record.apiModelId === 'deepseek-v4-pro',
)!;
const connection = {
  offeringId: offering.id,
  apiKey: 'attachment-flow-test-only',
  protocol: 'chat-completions' as const,
  baseURL: 'http://127.0.0.1:8199/attachment-flows',
  settings: { maxOutputTokens: 256 },
};
const owner = 'nonce:1:0';
const text = (value: string) => new TextEncoder().encode(value);

async function setup(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-attachment-flows-'));
  const databasePath = join(directory, 'flows.sqlite');
  const database = await openDatabase({
    databasePath,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = database.store as unknown as ConversationStore;
  const bodies: string[] = [];
  const gates: Promise<void>[] = [];
  const finished = new Map<string, PromiseWithResolvers<string>>();
  const waitRun = (runId: string) => {
    let entry = finished.get(runId);
    if (!entry) finished.set(runId, (entry = Promise.withResolvers<string>()));
    return entry.promise;
  };
  const inputsRef: { current?: ReturnType<typeof createSessionInputService> } = {};
  const runs = createRunController({
    store,
    emit(event) {
      if (event.type === 'run-finished') {
        if (!finished.has(event.runId)) finished.set(event.runId, Promise.withResolvers());
        finished.get(event.runId)!.resolve(event.status);
        inputsRef.current?.onRunFinished(event);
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
            bodies.push(String(init?.body));
            await gates.shift();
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
  const inputs = (inputsRef.current = createSessionInputService({
    store,
    isInternalSession: async () => false,
    startQueuedRun: chat.startQueuedRun,
    cancelRun: chat.cancelRun,
    resolveModelConnection: async () => ({ connection, userProfile: undefined as never }),
  }));
  const attachments = createAttachmentService({
    store,
    images: createImageFiles(join(directory, 'image-snapshots')),
    createId: randomUUID,
  });
  t.after(async () => {
    await inputs.dispose();
    await chat.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const sessionId = `flow-${randomUUID()}`;
  await store.createSession({ sessionId, title: sessionId });
  const stageText = async (entries: [string, string][], target = sessionId) => {
    const { draftId } = await attachments.createDraft({ ownerKey: owner }, { sessionId: target });
    const ids: string[] = [];
    for (const [name, value] of entries)
      ids.push(
        (
          await attachments.stageBytes(
            { ownerKey: owner },
            { draftId, attachmentId: randomUUID(), name, bytes: text(value) },
          )
        ).attachmentId,
      );
    return { draftId, ids };
  };
  const send = async (content: string, attached?: { draftId: string; ids: string[] }) =>
    chat.startRun(
      {
        sessionId,
        requestKey: randomUUID(),
        content,
        permissionMode: 'full',
        ...(attached ? { attachmentDraftId: attached.draftId, attachmentIds: attached.ids } : {}),
      },
      connection,
      undefined,
      undefined,
      owner,
    );
  const gate = () => {
    const entry = Promise.withResolvers<void>();
    gates.push(entry.promise);
    return entry.resolve;
  };
  const rows = (sql: string, ...args: string[]) => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      return db.prepare(sql).all(...args);
    } finally {
      db.close();
    }
  };
  return { store, bodies, inputs, sessionId, stageText, send, gate, waitRun, rows, database };
}

test('运行中带附件入队：不能引导，可移除附件与删除，派发时绑定并发给模型', async (t) => {
  const { store, bodies, inputs, sessionId, stageText, send, gate, waitRun, rows } = await setup(t);
  const release = gate();
  const running = await send('先做第一件事');
  const first = await stageText([
    ['a.md', 'AAA 附件甲'],
    ['b.md', 'BBB 附件乙'],
  ]);
  const enqueue = (attached: { draftId: string; ids: string[] }, content: string, steer = false) =>
    store.sessionInputAction({
      action: 'enqueue',
      sessionId,
      requestKey: randomUUID(),
      content,
      attachmentDraftId: attached.draftId,
      attachmentIds: attached.ids,
      attachmentOwnerKey: owner,
      ...(steer ? { steerRunId: running.run.runId } : {}),
    });
  const queued = await enqueue(first, '', true);
  assert.equal(queued.outcome, 'not-steerable', '带附件的待发项不能引导');
  const item = queued.queue.items.find((entry) => entry.inputId === queued.inputId)!;
  assert.equal(item.steerable, false);
  assert.equal(item.attachments?.length, 2);
  assert.equal(
    (
      await inputs.action({
        action: 'steer',
        sessionId,
        inputId: item.inputId,
        version: item.version,
        runId: running.run.runId,
      })
    ).outcome,
    'not-steerable',
  );
  // 移除一个附件后顺序连续；正文为空时不能移除最后一个。
  const removed = await inputs.action({
    action: 'remove-attachment',
    sessionId,
    inputId: item.inputId,
    version: item.version,
    attachmentId: first.ids[0]!,
  });
  assert.equal(removed.outcome, 'ok');
  const after = removed.queue.items.find((entry) => entry.inputId === item.inputId)!;
  assert.deepEqual(
    after.attachments?.map((a) => a.name),
    ['b.md'],
  );
  assert.equal(
    (
      await inputs.action({
        action: 'remove-attachment',
        sessionId,
        inputId: item.inputId,
        version: after.version,
        attachmentId: first.ids[1]!,
      })
    ).outcome,
    'empty',
  );
  // 第二个待发项随后被删除：软删除同时清掉附件行。
  const second = await enqueue(await stageText([['c.md', 'CCC']]), '稍后');
  const secondItem = second.queue.items.find((entry) => entry.inputId === second.inputId)!;
  await inputs.action({
    action: 'delete',
    sessionId,
    inputId: secondItem.inputId,
    version: secondItem.version,
  });
  assert.equal(rows('SELECT 1 FROM message_attachments WHERE name=?', 'c.md').length, 0);
  release();
  assert.equal(await waitRun(running.run.runId), 'completed');
  // 派发：队首的附件与新用户消息同一事务绑定，并出现在模型请求里。
  for (let index = 0; index < 50 && bodies.length < 2; index++)
    await new Promise((done) => setTimeout(done, 50));
  assert.ok(bodies[1], '队列已派发');
  assert.match(bodies[1]!, /BBB 附件乙/);
  assert.doesNotMatch(bodies[1]!, /AAA 附件甲/);
  const bound = rows("SELECT state,message_id FROM message_attachments WHERE name='b.md'")[0]!;
  assert.equal(bound['state'], 'bound');
});

test('分支把附件复制为独立行（新 ID、各自会话）；归档冻结包含附件正文', async (t) => {
  const { store, sessionId, stageText, send, waitRun, rows, gate, database } = await setup(t);
  const attached = await stageText([['plan.md', '迁移计划：先备份数据库']]);
  const first = await send('看计划', attached);
  assert.equal(await waitRun(first.run.runId), 'completed');
  const branchSessionId = `branch-${randomUUID()}`;
  await store.createConversationBranch({
    sessionId,
    messageId: first.outputMessage.messageId,
    branchSessionId,
    title: 'branch',
  });
  const copies = rows(
    "SELECT attachment_id,session_id FROM message_attachments WHERE name='plan.md' ORDER BY session_id",
  );
  assert.equal(copies.length, 2);
  assert.notEqual(copies[0]!['attachment_id'], copies[1]!['attachment_id']);
  const branchUser = (
    await store.listMessages({ sessionId: branchSessionId, limit: 10 })
  ).items.find((m) => m.role === 'user')!;
  const branchMessage = (await store.getMessage(branchUser.messageId))!;
  assert.equal(branchMessage.attachments?.[0]?.name, 'plan.md');
  // 归档：第二轮运行中冻结第一轮，来源记录含附件正文。
  const release = gate();
  const second = await send('继续');
  const sync = database.store as unknown as {
    prepareContextArchive: (input: unknown) => {
      status: string;
      jobId: string;
      generation: number;
    };
    freezeContextArchive: (input: unknown) => { status: string; jobId: string; generation: number };
    listContextArchiveChunks: (input: unknown) => {
      items: { text?: string; content?: string }[];
      nextOrdinal: number | null;
    };
  };
  let job = sync.prepareContextArchive({
    runId: second.run.runId,
    throughSequence: 2,
    expectedThroughSequence: 0,
    ruleVersion: 'test-v1',
  });
  while (job.status === 'freezing')
    job = sync.freezeContextArchive({
      runId: second.run.runId,
      jobId: job.jobId,
      generation: job.generation,
    });
  const page = sync.listContextArchiveChunks({
    runId: second.run.runId,
    jobId: job.jobId,
    generation: job.generation,
    limit: 32,
  });
  assert.match(JSON.stringify(page.items), /迁移计划：先备份数据库/);
  assert.match(JSON.stringify(page.items), /untrustedData/);
  release();
  assert.equal(await waitRun(second.run.runId), 'completed');
});
