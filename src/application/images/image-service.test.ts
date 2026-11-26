import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createImageService } from './image-service.ts';
import { createImageFiles } from '../../infrastructure/filesystem/image-files.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createReadImageTool } from '../../harness/tools/builtin/read-image.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import type { RunEvent } from '../../harness/ports/run-events.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import {
  MODEL_IMAGE_STEP_TIMEOUT_MS,
  MODEL_STEP_TIMEOUT_MS,
} from '../../shared/contracts/model-attempts.ts';
import {
  IMAGE_MAX_FILE_BYTES,
  imageReadInputSchema,
  type ImageReadResult,
} from '../../shared/contracts/tools/image-read.ts';
import { redactImageData } from '../../shared/models/redact-image-data.ts';
import { createModelDiagnosticLogger } from '../../backend/bootstrap/model-diagnostics.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';
import { readProtocolStream } from '../../../tests/fixtures/read-protocol-stream.ts';
import { ConversationView } from '../../ui/default/features/chat/message-events.ts';
import type { ChatConversationSnapshot } from '../../shared/contracts/chat.ts';
import type { ModelMessage } from 'ai';
import { modelVisibleToolResult } from '../../shared/contracts/tools/tool.ts';
import { offloadedImagePrefixCount } from './image-budget.ts';
import { createChatService } from '../conversations/chat-service.ts';
import { createDatabaseClient } from '../../infrastructure/database/client.ts';
import sharp from 'sharp';
import { DEFAULT_IMAGE_REQUEST_POLICY } from '../../shared/contracts/image-policy.ts';
import { teamReadReceipt } from '../../shared/contracts/team-read.ts';
import { createDeepSeekImageFiles } from '../../integrations/models/deepseek-image-files.ts';

const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } })
  .png()
  .toBuffer();
const signal = () => new AbortController().signal;
function imageHistory(records: readonly ToolExecution[]): ModelMessage[] {
  return [
    {
      role: 'assistant',
      content: records.map((record) => ({
        type: 'tool-call',
        toolCallId: record.callId,
        toolName: record.name,
        input: record.input,
      })),
    },
    ...records.map((record): ModelMessage => ({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: record.callId,
          toolName: record.name,
          output: {
            type: 'text',
            value: JSON.stringify(modelVisibleToolResult(record.result!, record.executionId)),
          },
        },
      ],
    })),
  ];
}
function imageCount(messages: readonly ModelMessage[]) {
  return messages.reduce(
    (count, message) =>
      count +
      (Array.isArray(message.content)
        ? message.content.filter(
            (part) => part.type === 'file' && part.mediaType.startsWith('image/'),
          ).length
        : 0),
    0,
  );
}
type Opened = Awaited<ReturnType<typeof openDatabase>>;
const asyncStore = (db: Opened) =>
  Object.fromEntries(
    Object.entries(db.store)
      .filter(([, value]) => typeof value === 'function')
      .map(([key, value]) => [
        key,
        async (...args: unknown[]) => Reflect.apply(value, db.store, args),
      ]),
  ) as unknown as ConversationStore;

async function fixture(
  action: (context: {
    directory: string;
    root: string;
    snapshots: string;
    databasePath: string;
    db: Opened;
    store: ConversationStore;
  }) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-image-'));
  await mkdir(join(directory, 'workspace'));
  const root = await realpath(join(directory, 'workspace'));
  const databasePath = join(directory, 'test.sqlite');
  const db = await openDatabase({
    databasePath,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  try {
    db.store.createSession({ sessionId: 'session', title: '图片' });
    db.store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: root });
    db.store.setPermission({ sessionId: 'session', mode: 'auto' });
    await writeFile(join(root, 'image.png'), png);
    await writeFile(join(root, 'notes.txt'), 'next step');
    await action({
      directory,
      root,
      snapshots: join(directory, 'images'),
      databasePath,
      db,
      store: asyncStore(db),
    });
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function imageRun(store: ConversationStore, root: string) {
  return store.beginRun({
    sessionId: 'session',
    runId: randomUUID(),
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '读图',
    workspaceRoot: root,
    permissionMode: 'auto',
  });
}

async function saveImage(
  store: ConversationStore,
  images: ReturnType<typeof createImageService>,
  run: Awaited<ReturnType<typeof imageRun>>,
  ordinal: number,
  input: { file_path: string } | { image_ref_id: string },
  approvedFile: string,
) {
  const stepId = randomUUID();
  const executionId = randomUUID();
  await store.beginModelStep({ runId: run.runId, stepId, ordinal });
  await store.beginTool({
    name: 'ReadImage',
    executionId,
    runId: run.runId,
    stepId,
    callId: executionId,
    messageId: run.outputMessageId,
    partId: executionId,
    ordinal: 0,
    revision: 1,
    parts: [],
  });
  await store.finishModelStep(stepId);
  await store.queueTool({ executionId, input });
  await store.claimTool(executionId);
  const result = await images.reader.read(input, {
    workspaceRoot: run.workspaceRoot!,
    sessionId: run.sessionId,
    executionId,
    signal: signal(),
    approvedFile,
  });
  return store.finishTool({ executionId, status: 'succeeded', result });
}

test('复用的最老图片省略算法同时处理数量、原始字节与边界', () => {
  const budget = { maxImages: 4, maxBytes: 20 };
  assert.equal(offloadedImagePrefixCount([5, 5, 5, 5], budget), 0);
  assert.equal(offloadedImagePrefixCount([1, 1, 1, 1, 1], budget), 1);
  assert.equal(offloadedImagePrefixCount([8, 8, 8], budget), 1);
  assert.equal(offloadedImagePrefixCount([1, 1, 8, 8, 8], budget), 3);
  assert.equal(
    offloadedImagePrefixCount(Array(601).fill(1), { maxImages: 600, countQuantum: 20 }),
    20,
  );
  assert.equal(offloadedImagePrefixCount([6, 6, 6, 6], { maxBytes: 20, byteQuantum: 10 }), 2);
});

test('团队工具图片仅在读取当轮内联，归档回执不会触发加载或上传', async () =>
  fixture(async ({ root, snapshots, store }) => {
    const files = createImageFiles(snapshots);
    const original = await imageRun(store, root);
    const record = await saveImage(
      store,
      createImageService(store, files),
      original,
      0,
      { file_path: 'image.png' },
      join(root, 'image.png'),
    );
    const run = { ...original, sessionId: 'team-dm-image-fixture' };
    const images = createImageService(
      {
        ...store,
        getRun: async (runId) => (runId === run.runId ? run : store.getRun(runId)),
        listImageOmissions: async () => [],
      },
      files,
    );
    let uploads = 0;
    const route = {
      policy: { ...DEFAULT_IMAGE_REQUEST_POLICY, maxFileBytes: 10_000_000 },
      async resolveFiles() {
        uploads++;
        return new Map();
      },
    };
    const messages = imageHistory([record]);
    const prepared = await images.prepareModelMessages(run, messages, signal(), true, route);
    assert.equal(imageCount(prepared), 1);
    assert.equal(uploads, 0);
    const later = { ...run, runId: randomUUID() };
    await assert.rejects(images.prepareModelMessages(later, messages, signal(), true, route), {
      code: 'image-reference-missing',
    });
    const withReceipt = messages.map((message): ModelMessage =>
      message.role !== 'tool'
        ? message
        : {
            ...message,
            content: message.content.map((part) =>
              part.type !== 'tool-result'
                ? part
                : {
                    ...part,
                    output: { type: 'text', value: JSON.stringify(teamReadReceipt) },
                  },
            ),
          },
    );
    assert.deepEqual(
      await images.prepareModelMessages(later, withReceipt, signal(), true, route),
      withReceipt,
    );
    assert.equal(uploads, 0);
  }));

test('十张图片在默认预算内完整保留，三种 SDK 都发送全部图片像素', async () =>
  fixture(async ({ root, snapshots, store }) => {
    const images = createImageService(store, createImageFiles(snapshots));
    const run = await imageRun(store, root);
    const records: ToolExecution[] = [];
    for (let index = 0; index < 10; index++)
      records.push(
        await saveImage(
          store,
          images,
          run,
          index,
          { file_path: 'image.png' },
          join(root, 'image.png'),
        ),
      );
    const history: ModelMessage[] = [
      { role: 'user', content: '帮我比较这十张图片' },
      ...imageHistory(records),
    ];
    const prepared = await images.prepareModelMessages(run, history, signal(), true);
    assert.equal(imageCount(prepared), 10);
    assert.deepEqual(await store.listImageOmissions('session'), []);
    const offering = getOfferingsOfProvider('minimax-cn').find(
      (record) => record.apiModelId === 'MiniMax-M3',
    )!;
    for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
      let body = '';
      const driver = await createModelDriver(
        {
          offeringId: offering.id,
          apiKey: 'test-image-key',
          protocol,
          settings: { maxOutputTokens: 128 },
        },
        undefined,
        {
          fetch: async (_url, init) => {
            body = String(init?.body);
            return new Response(protocolStream(protocol, { chunks: ['十张已查看'] }), {
              headers: { 'content-type': 'text/event-stream' },
            });
          },
        },
      );
      const result = [];
      for await (const event of driver.stream({
        messages: prepared,
        signal: signal(),
        tools: [createReadImageTool(images.reader)],
      }))
        result.push(event);
      assert.equal(body.split(png.toString('base64')).length - 1, 10, protocol);
      assert.ok(
        body.includes('通过 file_path'),
        'runtime image metadata must not change the user-selected prompt language',
      );
      assert.ok(
        !body.includes('runtimeImageContext'),
        'internal message markers must not reach the provider wire',
      );
      assert.ok(
        result.some((event) => event.type === 'text-delta' && event.delta === '十张已查看'),
      );
    }
  }));

test('文件上传失败时整个请求回退内联，不混用远端文件与图片字节', async () =>
  fixture(async ({ root, snapshots, store }) => {
    const images = createImageService(store, createImageFiles(snapshots));
    const run = await imageRun(store, root);
    const record = await saveImage(
      store,
      images,
      run,
      0,
      { file_path: 'image.png' },
      join(root, 'image.png'),
    );
    const prepared = await images.prepareModelMessages(
      run,
      imageHistory([record]),
      signal(),
      true,
      {
        policy: { ...DEFAULT_IMAGE_REQUEST_POLICY, maxFileBytes: 128 * 1024 * 1024 },
        async resolveFiles() {
          throw new Error('files unavailable');
        },
      },
    );
    assert.equal(imageCount(prepared), 1);
    const message = prepared.findLast((message) => message.role === 'user')!;
    assert.ok(message.role === 'user' && Array.isArray(message.content));
    const part = message.content.find((part) => part.type === 'file');
    assert.ok(part?.type === 'file');
    assert.equal(typeof part.data === 'object' && 'type' in part.data && part.data.type, 'data');
  }));

for (const mode of ['file', 'unavailable', 'stale'] as const) {
  test(`DeepSeek 实际模型驱动与 SDK 文件引用链路：${mode}`, async () =>
    fixture(async ({ root, snapshots, store }) => {
      const images = createImageService(store, createImageFiles(snapshots));
      const run = await imageRun(store, root);
      const record = await saveImage(
        store,
        images,
        run,
        0,
        { file_path: 'image.png' },
        join(root, 'image.png'),
      );
      let uploads = 0;
      let messages = 0;
      let body = '';
      const driver = await createModelDriver(
        {
          offeringId: 'deepseek/deepseek-flash',
          apiKey: 'fake-deepseek-key',
          protocol: 'anthropic',
          settings: { maxOutputTokens: 128 },
        },
        undefined,
        {
          imageFiles: createDeepSeekImageFiles(store),
          fetch: async (url, init) => {
            if (String(url).endsWith('/files')) {
              uploads++;
              if (mode === 'unavailable')
                return Response.json(
                  {
                    type: 'error',
                    error: { type: 'not_found_error', message: 'files unavailable' },
                  },
                  { status: 404 },
                );
              assert.ok(init?.body instanceof FormData);
              const file = init.body.get('file');
              assert.ok(file instanceof File);
              return Response.json({
                type: 'file',
                id: `file_${uploads}`,
                filename: file.name,
                mime_type: file.type,
                size_bytes: file.size,
                created_at: new Date().toISOString(),
              });
            }
            messages++;
            body = String(init?.body);
            if (mode === 'stale' && messages === 1)
              return Response.json(
                {
                  type: 'error',
                  error: { type: 'invalid_request_error', message: 'file_1 not found' },
                },
                { status: 400 },
              );
            const headers = new Headers(init?.headers);
            if (mode !== 'unavailable')
              assert.match(headers.get('anthropic-beta') ?? '', /files-api-2025-04-14/);
            return new Response(protocolStream('anthropic', { chunks: ['已查看图片'] }), {
              headers: { 'content-type': 'text/event-stream' },
            });
          },
        },
      );
      const prepared = await images.prepareModelMessages(
        run,
        imageHistory([record]),
        signal(),
        driver.imageInputSupported === true,
        driver.imageRoute,
      );
      const output: string[] = [];
      for await (const event of driver.stream({ messages: prepared, signal: signal() }))
        if (event.type === 'text-delta') output.push(event.delta);
      assert.equal(output.join(''), '已查看图片');
      if (mode === 'unavailable') {
        assert.ok(body.includes(png.toString('base64')));
        assert.ok(!body.includes('"file_id"'));
        assert.equal(uploads, 1);
      } else {
        assert.ok(body.includes(`"file_id":"file_${mode === 'stale' ? 2 : 1}"`));
        assert.ok(!body.includes(png.toString('base64')));
        assert.equal(uploads, mode === 'stale' ? 2 : 1);
        assert.equal(messages, mode === 'stale' ? 2 : 1);
      }
    }));
}

test('自定义数量预算省略最老出现，重新读取和重启保留相同选择', async () =>
  fixture(async ({ root, snapshots, store, db, databasePath }) => {
    const images = createImageService(store, createImageFiles(snapshots));
    const route = { policy: { ...DEFAULT_IMAGE_REQUEST_POLICY, maxImages: 4 } };
    const run = await imageRun(store, root);
    const records: ToolExecution[] = [];
    for (let index = 0; index < 5; index++)
      records.push(
        await saveImage(
          store,
          images,
          run,
          index,
          { file_path: 'image.png' },
          join(root, 'image.png'),
        ),
      );
    const history = imageHistory(records);
    // 纯文本模型只在派生请求中提示不可见；不消耗图片预算，也不持久省略。
    const textOnly = await images.prepareModelMessages(run, history, signal(), false);
    assert.equal(imageCount(textOnly), 0);
    assert.match(JSON.stringify(textOnly), /current model cannot view images/);
    assert.deepEqual(await store.listImageOmissions('session'), []);
    const first = await images.prepareModelMessages(run, history, signal(), true, route);
    assert.equal(imageCount(first), 4);
    assert.match(JSON.stringify(first), /Image omitted to fit request image limits/);
    assert.deepEqual(await store.listImageOmissions('session'), [records[0]!.executionId]);
    const firstAttachment = first.findIndex((message) => message.role === 'user');
    assert.equal(
      firstAttachment,
      6,
      'attachments follow every paired tool result, never split the result group',
    );
    assert.equal(imageCount(history), 0);
    await images.prepareModelMessages(run, history, signal(), true, route);
    assert.deepEqual(
      await store.listImageOmissions('session'),
      [records[0]!.executionId],
      'projection is idempotent',
    );

    const original = records[0]!.result as ImageReadResult;
    await writeFile(original.filePath, 'modified source');
    const reread = await saveImage(
      store,
      images,
      run,
      5,
      { image_ref_id: original.imageRefId },
      original.filePath,
    );
    assert.deepEqual(
      reread.result,
      original,
      'reread restores original pixels rather than the changed source',
    );
    const restoredImage = await createImageFiles(snapshots).load(original, signal());
    assert.deepEqual(Buffer.from(restoredImage), png);
    const refreshedHistory = [...history, ...imageHistory([reread])];
    const refreshed = await images.prepareModelMessages(
      run,
      refreshedHistory,
      signal(),
      true,
      route,
    );
    assert.equal(imageCount(refreshed), 4);
    assert.deepEqual(
      new Set(await store.listImageOmissions('session')),
      new Set([records[0]!.executionId, records[1]!.executionId]),
    );
    assert.equal(
      (await store.getToolExecution(records[0]!.executionId))!.result?.type,
      'image-reference',
    );
    await store.finishRun({ runId: run.runId, revision: 2, status: 'completed', parts: [] });
    db.close();
    // 通过正式数据库线程桥接验证新方法与重启后的省略状态。
    const client = createDatabaseClient({
      workerPath: resolve('src/infrastructure/database/worker.ts'),
      databasePath,
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    try {
      await client.ready;
      const restarted = createImageService(client.store, createImageFiles(snapshots));
      await restarted.initialize();
      const later = await imageRun(client.store, root);
      const afterRestart = await restarted.prepareModelMessages(
        later,
        refreshedHistory,
        signal(),
        true,
      );
      assert.equal(imageCount(afterRestart), 4);
      assert.deepEqual(
        new Set(await client.store.listImageOmissions('session')),
        new Set([records[0]!.executionId, records[1]!.executionId]),
      );
      await client.store.omitImageOccurrences({
        runId: later.runId,
        executionIds: [records[0]!.executionId],
      });
      assert.equal((await client.store.listImageOmissions('session')).length, 2);
    } finally {
      await client.close();
    }
  }));

test('按压缩后编码字节预算省略，拒绝伪造引用和已取消请求', async () =>
  fixture(async ({ root, snapshots, store }) => {
    const images = createImageService(store, createImageFiles(snapshots));
    const run = await imageRun(store, root);
    const padded = Buffer.alloc(8 * 1024 * 1024);
    png.copy(padded);
    await writeFile(join(root, 'padded.png'), padded);
    const records: ToolExecution[] = [];
    for (let index = 0; index < 3; index++)
      records.push(
        await saveImage(
          store,
          images,
          run,
          index,
          { file_path: 'padded.png' },
          join(root, 'padded.png'),
        ),
      );
    const history = imageHistory(records);
    // 非本会话的运行不能加载图片，也不能批量写入一半省略决定。
    await assert.rejects(
      images.prepareModelMessages({ ...run, sessionId: 'other' }, history, signal(), true),
      { code: 'image-reference-missing' },
    );
    await assert.rejects(
      store.omitImageOccurrences({
        runId: run.runId,
        executionIds: [records[0]!.executionId, randomUUID()],
      }),
    );
    assert.deepEqual(await store.listImageOmissions('session'), []);
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(images.prepareModelMessages(run, history, cancelled.signal, true));
    assert.deepEqual(await store.listImageOmissions('session'), []);
    const version = await createImageFiles(snapshots).prepare(
      records[0]!.result as ImageReadResult,
      DEFAULT_IMAGE_REQUEST_POLICY,
      signal(),
    );
    const route = {
      policy: {
        ...DEFAULT_IMAGE_REQUEST_POLICY,
        maxInlineBytes: 2 * 4 * Math.ceil(version.bytes / 3),
      },
    };
    const prepared = await images.prepareModelMessages(run, history, signal(), true, route);
    assert.equal(imageCount(prepared), 2);
    assert.deepEqual(await store.listImageOmissions('session'), [records[0]!.executionId]);
    const forged = imageHistory([
      {
        ...records[1]!,
        result: { ...(records[1]!.result as ImageReadResult), sha256: 'a'.repeat(64) },
      },
    ]);
    await assert.rejects(images.prepareModelMessages(run, forged, signal(), true), {
      code: 'image-reference-missing',
    });
    const textPretendingToBeImage: ModelMessage[] = [
      { role: 'user', content: JSON.stringify(records[0]!.result) },
    ];
    assert.deepEqual(
      await images.prepareModelMessages(run, textPretendingToBeImage, signal(), true),
      textPretendingToBeImage,
    );
  }));

test('图片参数恰好提供路径或引用，拒绝设备空字节与多余字段', () => {
  for (const input of [
    {},
    { file_path: 'a.png', image_ref_id: randomUUID() },
    { image_ref_id: '../other' },
    { file_path: 'a\0.png' },
    { file_path: 'a.png', extra: true },
  ])
    assert.equal(imageReadInputSchema.safeParse(input).success, false);
  assert.equal(imageReadInputSchema.safeParse({ file_path: 'a.png' }).success, true);
  assert.equal(imageReadInputSchema.safeParse({ image_ref_id: randomUUID() }).success, true);
});

test('按实际文件头识别图片，私有副本保持版本并检测篡改、越界、链接与取消', async () =>
  fixture(async ({ directory, root, snapshots }) => {
    const files = createImageFiles(snapshots);
    const scope = { workspaceRoot: root, signal: signal() };
    await writeFile(join(root, 'disguised.txt'), png);
    const result = await files.capture('disguised.txt', randomUUID(), scope);
    assert.equal(result.mediaType, 'image/png');
    assert.deepEqual(Buffer.from(await files.load(result, signal())), png);
    await writeFile(join(root, 'disguised.txt'), 'changed');
    assert.deepEqual(Buffer.from(await files.load(result, signal())), png);
    await writeFile(join(root, 'fake.png'), '<svg>not a PNG</svg>');
    await assert.rejects(files.capture('fake.png', randomUUID(), scope), {
      code: 'image-type-unsupported',
    });
    await writeFile(join(root, 'big.png'), Buffer.alloc(IMAGE_MAX_FILE_BYTES + 1));
    await assert.rejects(files.capture('big.png', randomUUID(), scope), {
      code: 'image-size-exceeded',
    });
    await writeFile(join(directory, 'outside.png'), png);
    await assert.rejects(files.capture('../outside.png', randomUUID(), scope), {
      code: 'read-path-denied',
    });
    await mkdir(join(directory, 'outside'));
    await writeFile(join(directory, 'outside', 'image.png'), png);
    await symlink(
      join(directory, 'outside'),
      join(root, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await assert.rejects(files.capture('linked/image.png', randomUUID(), scope), {
      code: 'read-path-denied',
    });
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(
      files.capture('image.png', randomUUID(), { ...scope, signal: abort.signal }),
      { code: 'image-cancelled' },
    );
    await writeFile(
      join(snapshots, 'objects', result.sha256.slice(0, 2), `${result.sha256}.bin`),
      Buffer.alloc(png.length),
    );
    await assert.rejects(files.load(result, signal()), { code: 'image-file-changed' });
    const repaired = await files.capture('image.png', randomUUID(), scope);
    assert.equal(repaired.sha256, result.sha256);
    assert.deepEqual(Buffer.from(await files.load(result, signal())), png);
  }));

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
  test(
    `${protocol} 真实 SDK 在后续请求和重启后的追问还原历史图片，数据库只保存引用`,
    { timeout: 20_000 },
    async () =>
      fixture(async ({ root, snapshots, store, db, databasePath }) => {
        const images = createImageService(store, createImageFiles(snapshots));
        await images.initialize();
        const permissions = createToolPermissions(
          store,
          createWorkspacePaths(),
          undefined,
          undefined,
          images.resolvePath,
        );
        const offering = getOfferingsOfProvider('minimax-cn').find(
          (record) => record.apiModelId === 'MiniMax-M3',
        );
        assert.ok(offering);
        const bodies: string[] = [];
        const deadlines: number[] = [];
        const driver = await createModelDriver(
          {
            offeringId: offering.id,
            apiKey: 'test-image-key',
            protocol,
            settings: { maxOutputTokens: 128 },
          },
          undefined,
          {
            onDiagnostic(event, detail) {
              if (event === 'sdk.start')
                deadlines.push((detail as { timeoutMs: number }).timeoutMs);
            },
            fetch: async (_url, init) => {
              bodies.push(String(init?.body));
              const stream =
                bodies.length === 1
                  ? readProtocolStream(protocol, { file_path: 'image.png' }, { name: 'ReadImage' })
                  : bodies.length === 2
                    ? readProtocolStream(
                        protocol,
                        { file_path: 'notes.txt' },
                        { name: 'Read', callId: 'text-read' },
                      )
                    : protocolStream(protocol, { chunks: ['已查看'] });
              return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
            },
          },
        );
        assert.equal(driver.imageInputSupported, true);
        const finished =
          Promise.withResolvers<Extract<RunEvent, { type: 'run-finished' | 'run-unconfirmed' }>>();
        const runs = createRunController({
          store,
          attempts: store,
          tools: {
            definitions: [createReadImageTool(images.reader), createReadTool(createFileReader())],
            store,
            authorize: permissions.authorize,
            prepareModelMessages: images.prepareModelMessages,
          },
          emit: (event) => {
            if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
              finished.resolve(event);
          },
        });
        try {
          const run = await runs.start({
            sessionId: 'session',
            requestKey: 'request',
            content: '查看图片后读取笔记',
            modelRef: offering.id,
            workspaceRoot: root,
            permissionMode: 'auto',
            loadHistory: async () => [],
            model: driver,
          });
          const end = await finished.promise;
          assert.equal(end.type === 'run-finished' && end.status, 'completed', JSON.stringify(end));
          assert.equal(bodies.length, 3);
          assert.equal(deadlines.length, 3);
          assert.ok(deadlines[0]! <= MODEL_STEP_TIMEOUT_MS);
          assert.ok(deadlines[1]! > MODEL_STEP_TIMEOUT_MS);
          assert.ok(deadlines[1]! <= MODEL_IMAGE_STEP_TIMEOUT_MS);
          assert.ok(deadlines[2]! > MODEL_STEP_TIMEOUT_MS);
          assert.ok(deadlines[2]! <= MODEL_IMAGE_STEP_TIMEOUT_MS);
          assert.equal(bodies[0]!.includes(png.toString('base64')), false);
          assert.equal(bodies[1]!.includes(png.toString('base64')), true);
          assert.ok(bodies[1]!.includes('image/png'));
          assert.equal(
            bodies[1]!.includes('[137,80,78,71'),
            false,
            'must be real file content, not a JSON byte array',
          );
          assert.equal(bodies[2]!.includes(png.toString('base64')), true);
          const message = await store.getMessage(run.outputMessageId);
          const toolView = message!.parts.find((part) => part.tool?.name === 'ReadImage')!.tool!;
          const saved = await store.getToolExecution(toolView.executionId);
          assert.equal(saved!.result!.type, 'image-reference');
          assert.equal(JSON.stringify(message).includes(png.toString('base64')), false);
          assert.equal(JSON.stringify(saved).includes(png.toString('base64')), false);
          // 覆盖后台到界面的真实消息契约，不能只证明模型和数据库已经收到图片。
          const snapshot: ChatConversationSnapshot = {
            sessionId: run.sessionId,
            subscriptionId: 'image-view',
            epoch: 'image-test',
            sequence: 0,
            activeRun: null,
            messages: { items: [message!], nextCursor: null },
          };
          const restoredView = new ConversationView(snapshot);
          try {
            await restoredView.initialize();
            assert.ok(restoredView.getMessages()[0]!.content.includes('已查看'));
          } finally {
            restoredView.close();
          }
          const imagePart = message!.parts.find((part) => part.tool?.name === 'ReadImage')!;
          const runningPart = {
            ...imagePart,
            ordinal: 0,
            tool: { ...toolView, status: 'running' as const, result: undefined },
          };
          const liveView = new ConversationView({
            ...snapshot,
            messages: {
              items: [{ ...message!, status: 'partial', content: '', parts: [runningPart] }],
              nextCursor: null,
            },
          });
          try {
            await liveView.initialize();
            const finalParts = [
              { ...imagePart, ordinal: 0 },
              {
                partId: 'image-answer',
                kind: 'text' as const,
                ordinal: 1,
                text: '图片已读取',
                state: 'complete' as const,
                startedAt: 1,
                endedAt: 2,
              },
            ];
            await liveView.apply({
              type: 'message-stream',
              version: 1,
              sessionId: run.sessionId,
              subscriptionId: snapshot.subscriptionId,
              epoch: snapshot.epoch,
              runId: run.runId,
              messageId: message!.messageId,
              fromSequence: 0,
              toSequence: 1,
              status: 'complete',
              parts: finalParts.map(({ text: _text, ...part }) => part),
              chunks: [
                {
                  type: 'tool-output-available',
                  toolCallId: imagePart.partId,
                  output: saved!.result,
                  dynamic: true,
                },
                { type: 'text-start', id: 'image-answer' },
                { type: 'text-delta', id: 'image-answer', delta: '图片已读取' },
                { type: 'text-end', id: 'image-answer' },
                { type: 'finish', finishReason: 'stop' },
              ],
            });
            assert.equal(liveView.getMessages()[0]!.content, '图片已读取');
          } finally {
            liveView.close();
          }
          assert.equal(
            await store.getLatestReadSnapshot({
              sessionId: 'session',
              filePath: join(root, 'image.png'),
            }),
            null,
            'image read must not authorize text mutation',
          );
          const result = saved!.result as ImageReadResult;
          await writeFile(join(root, 'image.png'), 'source changed');
          const reopened = createImageService(store, createImageFiles(snapshots));
          await reopened.initialize();
          assert.equal(await reopened.resolvePath(result.imageRefId, 'session'), result.filePath);
          await assert.rejects(reopened.resolvePath(result.imageRefId, 'other-session'), {
            code: 'image-reference-missing',
          });
          const reread = await reopened.reader.read(
            { image_ref_id: result.imageRefId },
            {
              workspaceRoot: root,
              sessionId: 'session',
              executionId: randomUUID(),
              signal: signal(),
              approvedFile: result.filePath,
            },
          );
          assert.deepEqual(reread, result);
          const history = imageHistory([saved!]);
          const restoredMessages = await reopened.prepareModelMessages(
            run,
            history,
            signal(),
            true,
          );
          assert.ok(JSON.stringify(restoredMessages).includes('image/png'));
          assert.equal(imageCount(restoredMessages), 1);
          assert.equal(
            imageCount(history),
            0,
            'request projection must not mutate durable history',
          );
          assert.deepEqual(await reopened.prepareModelMessages(run, [], signal(), true), []);
          await runs.dispose();
          db.close();
          const restoredDb = await openDatabase({
            databasePath,
            migrationsDirectory: resolve('src/infrastructure/database/migrations'),
          });
          try {
            const restored = createImageService(
              asyncStore(restoredDb),
              createImageFiles(snapshots),
            );
            await restored.initialize();
            assert.equal(await restored.resolvePath(result.imageRefId, 'session'), result.filePath);
            assert.equal(
              JSON.stringify(restoredDb.store.getMessage(run.outputMessageId)).includes(
                png.toString('base64'),
              ),
              false,
            );
            const completed = Promise.withResolvers<RunEvent>();
            const restoredStore = asyncStore(restoredDb);
            const followupRuns = createRunController({
              store: restoredStore,
              tools: {
                store: restoredStore,
                definitions: [],
                prepareModelMessages: restored.prepareModelMessages,
              },
              emit(event) {
                if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
                  completed.resolve(event);
              },
            });
            const chat = createChatService({
              conversations: restoredStore,
              runs: followupRuns,
              createModelDriver: () => ({
                // 即使当前模型没有工具调用能力，也必须还原它能查看的历史图片。
                imageInputSupported: true,
                toolsSupported: false,
                async *stream({ messages }) {
                  assert.equal(imageCount(messages), 1);
                  assert.ok(
                    messages.some(
                      (message) => message.role === 'user' && message.content === '再看图里的细节',
                    ),
                  );
                  yield { type: 'text-delta', delta: '再次查看原图' };
                  yield { type: 'finish' };
                },
              }),
            });
            try {
              const followup = await chat.startRun(
                { sessionId: 'session', requestKey: 'followup', content: '再看图里的细节' },
                { offeringId: offering.id, apiKey: 'test-image-key', protocol },
              );
              const event = await completed.promise;
              assert.equal(
                event.type === 'run-finished' && event.status,
                'completed',
                JSON.stringify(event),
              );
              assert.equal(
                (await restoredStore.getMessage(followup.run.outputMessageId))!.content,
                '再次查看原图',
              );
            } finally {
              await chat.dispose();
            }
          } finally {
            restoredDb.close();
          }
        } finally {
          await runs.dispose();
        }
      }),
  );
}

test('外部路径及历史引用始终按本运行授权，拒绝后不会读取图片', async () =>
  fixture(async ({ directory, root, store, snapshots, db }) => {
    const outside = join(directory, 'outside.png');
    await writeFile(outside, png);
    const images = createImageService(store, createImageFiles(snapshots));
    const permissions = createToolPermissions(
      store,
      createWorkspacePaths(),
      undefined,
      undefined,
      images.resolvePath,
    );
    const run = db.store.beginRun({
      sessionId: 'session',
      runId: randomUUID(),
      requestKey: randomUUID(),
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      content: 'read',
      workspaceRoot: root,
      permissionMode: 'auto',
    });
    let ordinal = 0;
    async function execution(input: unknown): Promise<ToolExecution> {
      const stepId = randomUUID();
      await store.beginModelStep({
        runId: run.runId,
        stepId,
        ordinal: ordinal++,
      });
      const id = randomUUID();
      await store.beginTool({
        executionId: id,
        runId: run.runId,
        stepId,
        callId: id,
        messageId: run.outputMessageId,
        partId: id,
        ordinal: 0,
        revision: 1,
        parts: [],
        name: 'ReadImage',
      });
      await store.finishModelStep(stepId);
      return store.queueTool({ executionId: id, input: input as { file_path: string } });
    }
    const queued = await execution({ file_path: outside });
    await assert.rejects(
      permissions.authorize(run, queued, signal(), async () => {
        const approval = (await store.listApprovals('session')).find(
          (entry) => entry.executionId === queued.executionId,
        )!;
        assert.equal(approval.path, outside);
        await permissions.decide({ approvalId: approval.request.approvalId, approved: false });
      }),
      { code: 'read-approval-denied' },
    );
    assert.deepEqual(await readdir(snapshots).catch(() => []), []);
    const anotherPermissions = createToolPermissions(
      store,
      createWorkspacePaths(),
      undefined,
      undefined,
      images.resolvePath,
    );
    db.store.setPermission({ sessionId: 'session', mode: 'full' });
    const stillRestricted = await execution({ file_path: outside });
    await assert.rejects(
      anotherPermissions.authorize(run, stillRestricted, signal(), async () => {
        const approval = (await store.listApprovals('session')).find(
          (entry) => entry.executionId === stillRestricted.executionId,
        )!;
        assert.equal(approval.path, outside);
        await anotherPermissions.decide({
          approvalId: approval.request.approvalId,
          approved: false,
        });
      }),
      { code: 'read-approval-denied' },
    );
  }));

test('纯文本模型没有 ReadImage 声明，不能通过伪造工具调用读取图片', async () =>
  fixture(async ({ root, store, snapshots }) => {
    const images = createImageService(store, createImageFiles(snapshots));
    // 断言放在回调外：回调里抛错只会让 done 永不完成，表现为超时而非失败。
    const done = Promise.withResolvers<Extract<RunEvent, { type: 'run-finished' }>>();
    let offeredTools: string[] | undefined;
    const runs = createRunController({
      store,
      tools: {
        store,
        definitions: [createReadImageTool(images.reader)],
        prepareModelMessages: images.prepareModelMessages,
      },
      emit: (event) => {
        if (event.type === 'run-finished') done.resolve(event);
      },
    });
    const model: ModelDriver = {
      toolsSupported: true,
      imageInputSupported: false,
      async *stream({ tools }): AsyncGenerator<ModelEvent> {
        // 过滤后没有可开放的工具时内核不传 tools，这里只记录，不在模型流里断言。
        offeredTools = (tools ?? []).map((tool) => tool.name);
        yield {
          type: 'tool-call',
          id: 'forged',
          name: 'ReadImage',
          input: { file_path: 'image.png' },
        };
        yield { type: 'finish' };
      },
    };
    try {
      await runs.start({
        sessionId: 'session',
        requestKey: 'no-image',
        content: 'read',
        modelRef: 'test',
        workspaceRoot: root,
        permissionMode: 'auto',
        loadHistory: async () => [],
        model,
      });
      const finished = await done.promise;
      assert.deepEqual(offeredTools, []);
      assert.equal(finished.status, 'failed');
      assert.equal(finished.errorCode, 'tool-unavailable');
      assert.deepEqual(await readdir(snapshots).catch(() => []), []);
    } finally {
      await runs.dispose();
    }
  }));

test('孤儿副本与临时文件在重启清理，未知执行的副本保留核对', async () =>
  fixture(async ({ snapshots, store }) => {
    const files = createImageFiles(snapshots);
    await mkdir(snapshots);
    const orphan = randomUUID();
    await writeFile(join(snapshots, `${orphan}.bin`), png);
    await writeFile(join(snapshots, `${randomUUID()}.bin.tmp`), png);
    await createImageService(store, files).initialize();
    assert.deepEqual(await readdir(snapshots), []);
  }));

test('图片回显不会进入错误诊断，已有认证脱敏保持有效', () => {
  const uri = `data:image/png;base64,${png.toString('base64')}`;
  assert.equal(redactImageData(uri), '[image omitted]');
  assert.equal(
    redactImageData(
      JSON.stringify({ source: { type: 'base64', data: png.toString('base64') } }),
    ).includes(png.toString('base64')),
    false,
  );
  const lines: string[] = [];
  const logger = createModelDiagnosticLogger([], {}, (line) => lines.push(line), 'verbose');
  logger('sdk.error', {
    authorization: 'secret-auth',
    error: new Error(uri),
    echo: JSON.stringify({ data: png.toString('base64') }),
    bytes: png,
  });
  assert.equal(lines.join('').includes(png.toString('base64')), false);
  assert.equal(lines.join('').includes('secret-auth'), false);
});

test('分支按继承授权使用来源图片，省略只记在分支，无关会话仍被拒绝', async () =>
  fixture(async ({ root, snapshots, store }) => {
    const images = createImageService(store, createImageFiles(snapshots));
    const run = await imageRun(store, root);
    const records: ToolExecution[] = [];
    for (let index = 0; index < 2; index++)
      records.push(
        await saveImage(
          store,
          images,
          run,
          index,
          { file_path: 'image.png' },
          join(root, 'image.png'),
        ),
      );
    await store.finishRun({ runId: run.runId, revision: 2, status: 'completed', parts: [] });
    await store.createConversationBranch({
      sessionId: 'session',
      messageId: run.outputMessageId,
      branchSessionId: 'branch',
      title: '图片（分支）',
    });
    const beginIn = (sessionId: string) =>
      store.beginRun({
        sessionId,
        runId: randomUUID(),
        requestKey: randomUUID(),
        inputMessageId: randomUUID(),
        outputMessageId: randomUUID(),
        content: '再看看那张图',
        workspaceRoot: root,
        permissionMode: 'auto',
      });
    const branchRun = await beginIn('branch');
    const history = imageHistory(records);
    const route = { policy: { ...DEFAULT_IMAGE_REQUEST_POLICY, maxImages: 1 } };
    const prepared = await images.prepareModelMessages(branchRun, history, signal(), true, route);
    assert.equal(imageCount(prepared), 1);
    assert.deepEqual(await store.listImageOmissions('branch'), [records[0]!.executionId]);
    assert.deepEqual(await store.listImageOmissions('session'), [], '分支省略不改来源');

    const original = records[1]!.result as ImageReadResult;
    const reread = await images.reader.read(
      { image_ref_id: original.imageRefId },
      {
        workspaceRoot: root,
        sessionId: 'branch',
        executionId: randomUUID(),
        signal: signal(),
        approvedFile: original.filePath,
      },
    );
    assert.equal(reread.type, 'image-reference', '分支可按引用重新读取继承的图片');

    await store.createSession({ sessionId: 'other', title: '无关' });
    await store.setSessionWorkspace({ sessionId: 'other', workspaceRoot: root });
    const otherRun = await beginIn('other');
    await assert.rejects(
      images.prepareModelMessages(otherRun, history, signal(), true, route),
      (error) => error instanceof FileReadError && error.code === 'image-reference-missing',
    );
  }));
