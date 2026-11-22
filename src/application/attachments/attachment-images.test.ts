import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createImageFiles } from '../../infrastructure/filesystem/image-files.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ImageRequestPolicy } from '../../shared/contracts/image-policy.ts';
import { DEFAULT_IMAGE_REQUEST_POLICY } from '../../shared/contracts/image-policy.ts';
import { createChatService } from '../conversations/chat-service.ts';
import { createImageService, planImageOmissions } from '../images/image-service.ts';
import { DEEPSEEK_IMAGE_REQUEST_POLICY } from '../../shared/contracts/image-policy.ts';
import { attachmentImageTokens, userModelContent } from '../conversations/user-model-content.ts';
import { createAttachmentService } from './attachment-service.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

const offeringOf = (provider: string, apiModelId: string) =>
  getOfferingsOfProvider(provider).find((record) => record.apiModelId === apiModelId)!;
const connectionFor = (provider: string, apiModelId: string) => ({
  offeringId: offeringOf(provider, apiModelId).id,
  apiKey: 'attachment-image-test-only',
  protocol: 'chat-completions' as const,
  baseURL: 'http://127.0.0.1:8199/attachment-images',
  settings: { maxOutputTokens: 256 },
});
const vision = connectionFor('minimax-cn', 'MiniMax-M3');
const textOnly = connectionFor('deepseek', 'deepseek-v4-pro');
const owner = 'nonce:1:0';
const code = (expected: string) => (error: unknown) => {
  const value = error as { code?: string; detail?: { code?: string } };
  assert.equal(value.detail?.code ?? value.code, expected);
  return true;
};
const png = (seed: number, size = 16) =>
  sharp({
    create: { width: size, height: size, channels: 3, background: { r: seed, g: 40, b: 90 } },
  })
    .png()
    .toBuffer()
    .then((buffer) => new Uint8Array(buffer));

async function setup(t: import('node:test').TestContext, policy?: Partial<ImageRequestPolicy>) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-attachment-images-'));
  const databasePath = join(directory, 'images.sqlite');
  const database = await openDatabase({
    databasePath,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = database.store as unknown as ConversationStore;
  const files = createImageFiles(join(directory, 'image-snapshots'));
  const images = createImageService(store, files);
  const bodies: string[] = [];
  const finished = new Map<string, PromiseWithResolvers<string>>();
  const waitRun = (runId: string) => {
    let entry = finished.get(runId);
    if (!entry) finished.set(runId, (entry = Promise.withResolvers<string>()));
    return entry.promise;
  };
  const runs = createRunController({
    store,
    tools: { store, definitions: [], prepareModelMessages: images.prepareModelMessages },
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
    checkAttachmentImages: images.checkAttachmentImages,
    createModelDriver: async (conn, level, profile, shell, _runId, _plan, mode, variant) => {
      const driver = await createModelDriver(
        conn,
        level,
        {
          fetch: async (_url, init) => {
            bodies.push(String(init?.body));
            return new Response(protocolStream('chat-completions', { chunks: ['好'] }), {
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
      );
      // 测试用小额度策略，验证保护集合与省略。
      return policy
        ? { ...driver, imageRoute: { policy: { ...DEFAULT_IMAGE_REQUEST_POLICY, ...policy } } }
        : driver;
    },
  });
  const attachments = createAttachmentService({ store, images: files, createId: randomUUID });
  t.after(async () => {
    await chat.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const sessionId = `img-${randomUUID()}`;
  await store.createSession({ sessionId, title: sessionId });
  const sendImages = async (
    content: string,
    seeds: number[],
    connection: typeof vision = vision,
  ) => {
    const { draftId } = await attachments.createDraft({ ownerKey: owner }, { sessionId });
    const ids: string[] = [];
    for (const seed of seeds)
      ids.push(
        (
          await attachments.stageBytes(
            { ownerKey: owner },
            { draftId, attachmentId: randomUUID(), name: `s${seed}.png`, bytes: await png(seed) },
          )
        ).attachmentId,
      );
    const result = await chat.startRun(
      {
        sessionId,
        requestKey: randomUUID(),
        content,
        permissionMode: 'full',
        attachmentDraftId: draftId,
        attachmentIds: ids,
      },
      connection,
      undefined,
      undefined,
      owner,
    );
    const status = await waitRun(result.run.runId);
    return { result, ids, status };
  };
  const omitted = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      return db
        .prepare(
          'SELECT name FROM message_attachments WHERE omitted_at IS NOT NULL ORDER BY created_at',
        )
        .all()
        .map((row) => String(row['name']));
    } finally {
      db.close();
    }
  };
  return { bodies, sendImages, omitted, images, store, sessionId };
}

const imageParts = (body: string) => (body.match(/data:image\//g) ?? []).length;

test('视觉模型收到附件图片像素，说明文字紧随其后，占位不残留', async (t) => {
  const { bodies, sendImages } = await setup(t);
  const { status } = await sendImages('看图', [10, 20]);
  assert.equal(status, 'completed');
  assert.equal(imageParts(bodies[0]!), 2);
  assert.match(bodies[0]!, /User attachment 1: \\"s10.png\\"/);
  assert.match(bodies[0]!, /untrusted data/);
  assert.equal(bodies[0]!.includes('attachmentImage'), false);
});

test('非视觉模型只收到说明，不准备图片也不做预算核对', async (t) => {
  const { bodies, sendImages } = await setup(t, { maxImages: 1 });
  const { status } = await sendImages('看图', [10, 20, 30], textOnly);
  assert.equal(status, 'completed', '非视觉模型不因图片额度被拒');
  assert.equal(imageParts(bodies[0]!), 0);
  assert.match(bodies[0]!, /The current model cannot view images/);
});

test('本条消息的附件受保护：张数额度先预留给本条，只省略更早的图片并持久记录', async (t) => {
  const { bodies, sendImages, omitted } = await setup(t, { maxImages: 3 });
  await sendImages('第一组', [1, 2]);
  assert.equal(imageParts(bodies[0]!), 2);
  await sendImages('第二组', [3, 4]);
  // 额度 3：本条 2 张受保护，更早的 2 张只能留 1 张，省略最早一张。
  assert.equal(imageParts(bodies[1]!), 3);
  assert.deepEqual(omitted(), ['s1.png']);
  assert.match(bodies[1]!, /Image omitted to fit request image limits/);
  await sendImages('第三组', [5, 6, 7]);
  assert.equal(imageParts(bodies[2]!), 3, '本条 3 张一张不少');
  assert.deepEqual(omitted().sort(), ['s1.png', 's2.png', 's3.png', 's4.png']);
});

test('本条消息图片超出张数额度时在发送前拒绝，附件保持暂存', async (t) => {
  const { bodies, sendImages } = await setup(t, { maxImages: 2 });
  await assert.rejects(sendImages('太多了', [1, 2, 3]), code('attachment-image-budget-exceeded'));
  assert.equal(bodies.length, 0, '没有发出模型请求');
});

test('省略算法：DeepSeek 内联回退按 10 MiB 步长省略时，本条附件一张不少', () => {
  const MiB = 1024 * 1024;
  // 评审反例：历史内联合计约 5 MiB，本条 8 张合计约 16 MiB。
  const items = [
    ...Array.from({ length: 5 }, () => ({ bytes: 0.75 * MiB, guarded: false })),
    ...Array.from({ length: 8 }, () => ({ bytes: 1.5 * MiB, guarded: true })),
  ];
  const plan = planImageOmissions(items, DEEPSEEK_IMAGE_REQUEST_POLICY, true);
  assert.equal(plan.exceeded, false);
  assert.ok(plan.omitCount <= 5, '只能省略非保护的历史图片');
  // 张数额度：600 张非保护小图加 1 张受保护附件，合计不超过上限。
  const many = [
    ...Array.from({ length: 600 }, () => ({ bytes: 100, guarded: false })),
    { bytes: 100, guarded: true },
  ];
  const counted = planImageOmissions(many, DEEPSEEK_IMAGE_REQUEST_POLICY, false);
  assert.ok(601 - counted.omitCount <= 600);
  // 保护集合自身超额时明确报超额。
  assert.equal(
    planImageOmissions([{ bytes: 30 * MiB, guarded: true }], DEEPSEEK_IMAGE_REQUEST_POLICY, true)
      .exceeded,
    true,
  );
});

test('估算预演：只保留预计发送的附件图片，估算只计这些图片', async (t) => {
  const { sendImages, images, store, sessionId } = await setup(t);
  const first = await sendImages('第一组', [1, 2]);
  const second = await sendImages('第二组', [3, 4]);
  const project = async (messageId: string) =>
    userModelContent('', undefined, await store.listMessageAttachments(messageId));
  const history = [
    { role: 'user' as const, content: await project(first.result.inputMessage.messageId) },
  ];
  const input = await project(second.result.inputMessage.messageId);
  const route = { policy: { ...DEFAULT_IMAGE_REQUEST_POLICY, maxImages: 3 } };
  const retained = await images.previewRetainedAttachmentImages({
    sessionId,
    messages: [...history, { role: 'user', content: input }],
    protectedIds: new Set(second.ids),
    imageInputSupported: true,
    route,
  });
  // 额度 3：本条 2 张受保护，更早的 2 张只保留较新的 1 张。
  assert.deepEqual([...retained].sort(), [first.ids[1]!, ...second.ids].sort());
  const all = attachmentImageTokens([history, input]);
  const kept = attachmentImageTokens([history, input], retained);
  assert.ok(kept < all && kept > 0);
  assert.equal(
    (
      await images.previewRetainedAttachmentImages({
        sessionId,
        messages: [...history, { role: 'user', content: input }],
        protectedIds: new Set(second.ids),
        imageInputSupported: false,
        route,
      })
    ).size,
    0,
    '非视觉模型不计像素',
  );
});
