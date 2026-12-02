import assert from 'node:assert/strict';
import { createFileBrowserSystem } from '../../infrastructure/filesystem/file-browser-system.ts';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink, truncate } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { outputFence, outputViews } from '../../../tests/fixtures/output-views.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { canonicalWorkspace } from '../../infrastructure/filesystem/workspace-path.ts';
import { readBrowserPreview } from '../../infrastructure/filesystem/file-browser-io.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createMessageImageService } from './message-image-service.ts';
import { messageImageSources } from './message-image-sources.ts';
import { localImageSources } from '../../shared/local-image-reference.ts';
import { previewResultSchema } from '../../shared/contracts/files.ts';

const files = {
  previews: createFileBrowserSystem({ highlightWorkerPath: '' }),
  paths: createWorkspacePaths(),
};

function imageList(...paths: string[]) {
  return outputFence({
    ...outputViews[0],
    items: paths.map((path) => ({
      title: '预览',
      description: '说明中的 ![示例](out/description.png) 保持原文',
      image: { path, alt: '预览' },
    })),
  });
}

test('本地图片只识别明确图片语法，代码与网络图片不读盘', () => {
  assert.deepEqual(
    localImageSources(
      '![图](out/a.png)\n\n![网络](https://example.com/a.png)\n\n[普通](out/b.png)\n\n`![代码](out/c.png)`\n\n```md\n![代码](out/d.png)\n```',
    ),
    ['out/a.png'],
  );
  assert.deepEqual(localImageSources('![尚未结束](out/a.png'), []);
  assert.deepEqual(localImageSources('![中文](<测试 image.png>)'), ['测试 image.png']);
});

test('仅闭合且有效的顶层图文列表参与本地图片提取', () => {
  const card = imageList('out/card.png');
  const invalid = card.replace('"v": 1', '"v": 99');
  const quoted = card
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  const nested = card
    .split('\n')
    .map((line, index) => `${index === 0 ? '- ' : '  '}${line}`)
    .join('\n');
  for (const content of [
    card.slice(0, -3),
    card.replace('limea-view', 'json'),
    '````markdown\n' + card + '\n````',
    invalid,
    quoted,
    nested,
    JSON.stringify(card),
    outputFence(outputViews[0]),
  ]) {
    assert.deepEqual(localImageSources(content), [], content);
  }
  assert.deepEqual(localImageSources(card), ['out/card.png']);
});

test('普通图片和卡片图片按正文顺序去重，共用 24 张预算', () => {
  const paths = Array.from({ length: 24 }, (_, index) => `out/card-${index}.png`);
  const content = [
    '![先出现](out/first.png)',
    imageList('out/first.png', 'out/second.png'),
    '![再次出现](out/second.png) ![第三个](out/third.png)',
    imageList(...paths),
    '![超出预算](out/last.png)',
  ].join('\n\n');
  assert.deepEqual(localImageSources(content), [
    'out/first.png',
    'out/second.png',
    'out/third.png',
    ...paths.slice(0, 21),
  ]);
});

test('图片快照保持历史版本、隔离会话与路径，文件树可读取当前版本', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-local-images-'));
  const dbPath = join(directory, 'test.sqlite');
  const migrationsDirectory = resolve('src/infrastructure/database/migrations');
  let db = await openDatabase({ databasePath: dbPath, migrationsDirectory });
  try {
    await mkdir(join(directory, 'workspace'));
    const root = await canonicalWorkspace(join(directory, 'workspace'));
    const path = join(root, '测试 image.png');
    const bytes = await readFile(resolve('tests/fixtures/test-image.png'));
    await writeFile(path, bytes);
    const outside = join(directory, 'private.png');
    await writeFile(outside, bytes);
    db.store.registerWorkspace({
      workspaceId: 'workspace',
      root,
      kind: 'project',
      selected: false,
    });
    db.store.createSession({ sessionId: 'session', title: '图片' });
    db.store.beginRun({
      sessionId: 'session',
      runId: 'run',
      requestKey: 'key',
      inputMessageId: 'user',
      outputMessageId: 'assistant',
      content: imageList('测试 image.png'),
      workspaceId: 'workspace',
      workspaceRoot: root,
    });
    const source = pathToFileURL(path).href;
    const outsideSource = pathToFileURL(outside).href;
    const content = `![错误编码](bad%ZZ.png)\n\n![预览](${source})\n\n${imageList('测试 image.png', outsideSource)}`;
    db.store.saveOutput({ runId: 'run', revision: 1, content });
    const message = db.store.getMessage('assistant');
    assert.ok(message);
    for (const sessionId of ['team-dm-member', 'team-group:department']) {
      assert.deepEqual(messageImageSources({ ...message, sessionId }), ['bad%ZZ.png', source]);
    }
    const asyncStore = () =>
      new Proxy({} as ConversationStore, {
        get:
          (_, name: keyof ConversationStore) =>
          async (...args: unknown[]) =>
            Reflect.apply(db.store[name] as (...args: unknown[]) => unknown, db.store, args),
      });
    let service = createMessageImageService(asyncStore(), files);
    await service.capture('assistant');
    const input = { sessionId: 'session', messageId: 'assistant', source };
    const cardInput = { ...input, source: '测试 image.png' };
    const card = db.store.getSavedMessageImage(cardInput);
    assert.equal(card?.state, 'ready');
    const saved = await service.get(input);
    assert.equal(saved.state, 'ready');
    assert.ok(saved.image?.width);
    assert.equal(saved.relativePath, '测试 image.png');
    assert.equal((await service.get({ ...input, source: outsideSource })).state, 'unavailable');
    assert.equal(
      (await service.get({ ...input, source: '%E6%B5%8B%E8%AF%95%20image.png' })).image?.dataUrl,
      saved.image?.dataUrl,
    );
    await assert.rejects(service.get({ ...input, sessionId: 'other' }));
    await assert.rejects(service.get({ ...input, source: 'not-in-message.png' }));
    await assert.rejects(
      service.get({ ...cardInput, messageId: 'user' }),
      /image-reference-missing/,
    );
    const preview = await readBrowserPreview(
      root,
      '测试 image.png',
      { byteOffset: 0, startLine: 1 },
      new AbortController().signal,
    );
    assert.equal(preview.result.kind, 'image');
    assert.equal(previewResultSchema.safeParse(preview.result).success, true);
    await writeFile(path, 'not an image');
    assert.equal((await service.get({ ...input, current: true })).state, 'unavailable');
    assert.deepEqual(await service.get(input), saved);
    db.close();
    db = await openDatabase({ databasePath: dbPath, migrationsDirectory });
    service = createMessageImageService(asyncStore(), files);
    await rm(path);
    assert.deepEqual(await service.get(input), saved);
    assert.deepEqual(await service.get(cardInput), card);
    assert.equal(
      (await service.get({ ...input, source: '%E6%B5%8B%E8%AF%95%20image.png', current: false }))
        .image?.dataUrl,
      saved.image?.dataUrl,
    );
  } finally {
    db.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-local-images-'))));
    await rm(directory, { recursive: true, force: true });
  }
});

test('只复用同会话成功的读图授权，未完成快照不在重启后静默重读', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-local-images-'));
  const databasePath = join(directory, 'test.sqlite');
  const migrationsDirectory = resolve('src/infrastructure/database/migrations');
  let db = await openDatabase({ databasePath, migrationsDirectory });
  try {
    await mkdir(join(directory, 'workspace'));
    const root = await canonicalWorkspace(join(directory, 'workspace'));
    const outside = join(directory, 'outside.png');
    const bytes = await readFile(resolve('tests/fixtures/test-image.png'));
    await writeFile(outside, bytes);
    await writeFile(join(root, 'pending.png'), bytes);
    db.store.registerWorkspace({
      workspaceId: 'workspace',
      root,
      kind: 'project',
      selected: false,
    });
    for (const sessionId of ['allowed', 'other']) {
      db.store.createSession({ sessionId, title: sessionId });
      db.store.beginRun({
        sessionId,
        runId: sessionId,
        requestKey: sessionId,
        inputMessageId: `${sessionId}-user`,
        outputMessageId: `${sessionId}-assistant`,
        content: '图片',
        workspaceId: 'workspace',
        workspaceRoot: root,
      });
    }
    db.store.beginModelStep({ runId: 'allowed', stepId: 'step', ordinal: 0 });
    db.store.beginTool({
      name: 'ReadImage',
      runId: 'allowed',
      stepId: 'step',
      executionId: 'read',
      callId: 'call',
      messageId: 'allowed-assistant',
      partId: 'tool',
      ordinal: 0,
      revision: 1,
      parts: [],
    });
    db.store.finishModelStep('step');
    db.store.queueTool({ executionId: 'read', input: { file_path: outside } });
    db.store.claimTool('read');
    assert.equal(db.store.findReadableImage({ sessionId: 'allowed', path: outside }), false);
    db.store.finishTool({
      executionId: 'read',
      status: 'succeeded',
      result: {
        type: 'image-reference',
        imageRefId: randomUUID(),
        filePath: outside,
        mediaType: 'image/png',
        sizeBytes: bytes.length,
        sha256: 'a'.repeat(64),
      },
    });
    const source = pathToFileURL(outside).href;
    for (const sessionId of ['allowed', 'other'])
      db.store.saveOutput({
        runId: sessionId,
        revision: 2,
        content: `${imageList(source)}\n\n![中断](pending.png)`,
      });
    const pending = { sessionId: 'allowed', messageId: 'allowed-assistant', source: 'pending.png' };
    db.store.saveMessageImage({
      ...pending,
      value: { source: 'pending.png', state: 'pending', capturedAt: 1 },
    });
    db.close();
    db = await openDatabase({ databasePath, migrationsDirectory });
    const store = new Proxy({} as ConversationStore, {
      get:
        (_, name: keyof ConversationStore) =>
        async (...args: unknown[]) =>
          Reflect.apply(db.store[name] as (...args: unknown[]) => unknown, db.store, args),
    });
    const service = createMessageImageService(store, files);
    assert.equal(
      (await service.get({ sessionId: 'allowed', messageId: 'allowed-assistant', source })).state,
      'ready',
    );
    assert.equal(
      (await service.get({ sessionId: 'other', messageId: 'other-assistant', source })).error,
      'path-denied',
    );
    assert.equal((await service.get(pending)).error, 'capture-interrupted');
    assert.equal((await service.get({ ...pending, current: true })).state, 'ready');
    assert.equal((await service.get(pending)).error, 'capture-interrupted');
    await service.dispose();
    assert.throws(() => service.get(pending));
  } finally {
    db.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-local-images-'))));
    await rm(directory, { recursive: true, force: true });
  }
});

test('图片预览拒绝坏图、超限文件、目录连接与取消后的读取', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-local-images-'));
  try {
    const root = await canonicalWorkspace(directory);
    const bytes = await readFile(resolve('tests/fixtures/test-image.png'));
    await writeFile(join(root, 'bad.png'), bytes.subarray(0, 100));
    await writeFile(join(root, 'large.png'), bytes);
    await truncate(join(root, 'large.png'), 32 * 1024 * 1024 + 1);
    const read = (path: string, signal = new AbortController().signal) =>
      readBrowserPreview(root, path, { byteOffset: 0, startLine: 1 }, signal);
    await assert.rejects(read('bad.png'), /image-invalid/);
    await assert.rejects(read('large.png'), /image-too-large/);
    await mkdir(join(root, 'target'));
    await writeFile(join(root, 'target', 'image.png'), bytes);
    await symlink(
      join(root, 'target'),
      join(root, 'link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await assert.rejects(read('link/image.png'));
    await assert.rejects(read('target/image.png', AbortSignal.abort()));
  } finally {
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-local-images-'))));
    await rm(directory, { recursive: true, force: true });
  }
});
