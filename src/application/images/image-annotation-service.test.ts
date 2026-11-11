import assert from 'node:assert/strict';
import test from 'node:test';
import { createImageAnnotationService } from './image-annotation-service.ts';
import type { AnnotationDocument } from '../../shared/contracts/image-annotation.ts';
import type { MessageImage } from '../../shared/contracts/local-images.ts';
import type { SessionSummary } from '../ports/conversation-store.ts';
import type { ChatMessage } from '../../shared/contracts/chat.ts';

const document: AnnotationDocument = {
  version: 1,
  target: { messageId: 'assistant-1', source: 'draft.png' },
  nextIndex: 1,
  image: { width: 800, height: 600 },
  items: [],
};

test('保存时由宿主盖章时间戳，渲染进程传入的 now 不会进入存储', async () => {
  const received: { now?: number }[] = [];
  const service = createImageAnnotationService({
    getImageAnnotation: async () => null,
    saveImageAnnotation: async (input) => {
      received.push({ now: input.now });
    },
  });
  const before = Date.now();
  await service.save({
    sessionId: 'session-1',
    messageId: 'assistant-1',
    source: 'draft.png',
    document,
    now: 1,
  } as never);
  const after = Date.now();
  assert.equal(received.length, 1);
  assert.ok((received[0]!.now ?? 0) >= before && (received[0]!.now ?? 0) <= after);
  assert.notEqual(received[0]!.now, 1);
});

const snapshotImage = (patch: Partial<MessageImage> = {}): MessageImage => ({
  state: 'ready',
  source: 'draft.png',
  capturedAt: 1,
  path: '/workspace/draft.png',
  workspaceId: 'workspace-1',
  relativePath: 'draft.png',
  size: 1024,
  image: { dataUrl: 'data:image/png;base64,AAAA', width: 800, height: 600 },
  sourceSize: { width: 800, height: 600 },
  ...patch,
});

function insertFixture() {
  const state: {
    session: SessionSummary | null;
    saved: MessageImage | null;
    current: MessageImage;
    model: { toolsSupported: boolean; imageInputSupported: boolean } | null;
  } = {
    session: {
      sessionId: 'session-1',
      workspaceId: 'workspace-1',
      username: '',
      title: '标注',
      preview: '',
      createdAt: 1,
      updatedAt: 1,
      conversationMode: 'work',
    } as unknown as SessionSummary,
    saved: snapshotImage(),
    current: snapshotImage(),
    model: { toolsSupported: true, imageInputSupported: true },
  };
  const service = createImageAnnotationService(
    {
      getImageAnnotation: async () => null,
      saveImageAnnotation: async () => {},
    },
    {
      getMessage: async () => null,
      getSession: async () => state.session,
      getSavedMessageImage: async () => state.saved,
      readCurrent: async () => state.current,
      resolveModel: async () => state.model,
    },
  );
  const input = { sessionId: 'session-1', messageId: 'assistant-1', source: 'draft.png' };
  return { service, state, input };
}

test('全部条件满足时给出相对路径', async () => {
  const { service, input } = insertFixture();
  assert.deepEqual(await service.plan(input), { relativePath: 'draft.png' });
});

test('工作区不匹配、缺少相对路径、预览缺失都只插清单', async () => {
  for (const [patch, reason] of [
    [{ workspaceId: 'workspace-2' }, 'workspace-mismatch'],
    [{ relativePath: undefined }, 'no-relative-path'],
    [{ state: 'pending' as const }, 'preview-missing'],
    [{ state: 'unavailable' as const }, 'preview-missing'],
  ] as const) {
    const { service, state, input } = insertFixture();
    state.saved = snapshotImage(patch);
    assert.deepEqual(await service.plan(input), { reason }, reason);
  }
  const { service, state, input } = insertFixture();
  state.saved = null;
  assert.deepEqual(await service.plan(input), { reason: 'preview-missing' });
});

test('文件变化与源图超限都只插清单', async () => {
  const changed = insertFixture();
  changed.state.current = snapshotImage({
    image: { dataUrl: 'data:image/png;base64,BBBB', width: 800, height: 600 },
  });
  assert.deepEqual(await changed.service.plan(changed.input), { reason: 'version-changed' });

  const long = insertFixture();
  long.state.current = snapshotImage({ sourceSize: { width: 9000, height: 100 } });
  // 预览能生成（8190×91），但源图单边超过 8192，ReadImage 会拒绝。
  assert.deepEqual(await long.service.plan(long.input), { reason: 'source-too-large' });

  const heavy = insertFixture();
  heavy.state.current = snapshotImage({ size: 21 * 1024 * 1024 });
  assert.deepEqual(await heavy.service.plan(heavy.input), { reason: 'source-too-large' });

  const unknown = insertFixture();
  unknown.state.current = snapshotImage({ sourceSize: undefined });
  assert.deepEqual(await unknown.service.plan(unknown.input), { reason: 'source-too-large' });
});

test('当前配置读不了图时只插清单', async () => {
  const noModel = insertFixture();
  noModel.state.model = null;
  assert.deepEqual(await noModel.service.plan(noModel.input), {
    reason: 'read-image-unavailable',
  });

  const noImage = insertFixture();
  noImage.state.model = { toolsSupported: true, imageInputSupported: false };
  assert.deepEqual(await noImage.service.plan(noImage.input), {
    reason: 'read-image-unavailable',
  });

  // 能收图但不能调工具的配置（例如部分 OCR 模型）不能写路径。
  const noTools = insertFixture();
  noTools.state.model = { toolsSupported: false, imageInputSupported: true };
  assert.deepEqual(await noTools.service.plan(noTools.input), {
    reason: 'read-image-unavailable',
  });

  // 模式不开放 ReadImage 时不写路径；现有三个 active 模式都开放，这里是防御分支。
  const closedMode = insertFixture();
  closedMode.state.session = {
    ...closedMode.state.session!,
    conversationMode: 'group' as never,
  };
  assert.deepEqual(await closedMode.service.plan(closedMode.input), {
    reason: 'read-image-unavailable',
  });
});

test('会话不存在或重读失败时分别拒绝与降级', async () => {
  const missing = insertFixture();
  missing.state.session = null;
  await assert.rejects(missing.service.plan(missing.input), /image-reference-missing/);

  // 会话未绑定工作区：没有「当前工作区」可比，只能插清单。
  const unbound = insertFixture();
  unbound.state.session = { ...unbound.state.session!, workspaceId: null };
  assert.deepEqual(await unbound.service.plan(unbound.input), { reason: 'workspace-mismatch' });

  const unreadable = insertFixture();
  const service = createImageAnnotationService(
    { getImageAnnotation: async () => null, saveImageAnnotation: async () => {} },
    {
      getMessage: async () => null,
      getSession: async () => unreadable.state.session,
      getSavedMessageImage: async () => unreadable.state.saved,
      readCurrent: async () => {
        throw new Error('workspace-changed');
      },
      resolveModel: async () => unreadable.state.model,
    },
  );
  // 读不到当前文件就无法确认版本，只插清单；不要误报成「文件已变化」以外的新原因。
  assert.deepEqual(await service.plan(unreadable.input), { reason: 'version-changed' });
});

test('未注入核对能力时拒绝规划，避免悄悄放出路径', async () => {
  const service = createImageAnnotationService({
    getImageAnnotation: async () => null,
    saveImageAnnotation: async () => {},
  });
  await assert.rejects(
    service.plan({ sessionId: 'session-1', messageId: 'assistant-1', source: 'draft.png' }),
    /image-annotation-insert-unavailable/,
  );
});

test('中文与空格路径按消息原文归一：读写与核对都命中同一个快照键', async () => {
  const received: string[] = [];
  let savedTarget = '';
  const message = {
    sessionId: 'session-1',
    // 含空格的中文路径在 Markdown 里用尖括号写法，快照按尖括号里的原文保存。
    parts: [{ kind: 'text', text: '![预览](<测试 image.png>)' }],
  } as unknown as ChatMessage;
  const service = createImageAnnotationService(
    {
      getImageAnnotation: async (input) => {
        received.push(input.source);
        return null;
      },
      saveImageAnnotation: async (input) => {
        received.push(input.source);
        savedTarget = input.document.target.source;
      },
    },
    {
      getMessage: async () => message,
      getSession: async () =>
        ({ sessionId: 'session-1', workspaceId: 'workspace-1', conversationMode: 'work' }) as never,
      getSavedMessageImage: async (input) => {
        received.push(input.source);
        return snapshotImage();
      },
      readCurrent: async (input) => {
        received.push(input.source);
        return snapshotImage();
      },
      resolveModel: async () => ({ toolsSupported: true, imageInputSupported: true }),
    },
  );
  const encoded = encodeURIComponent('测试 image.png');
  const input = { sessionId: 'session-1', messageId: 'assistant-1', source: encoded };
  await service.get(input);
  await service.save({
    ...input,
    document: { ...document, target: { messageId: 'assistant-1', source: encoded } },
  });
  assert.deepEqual(await service.plan(input), { relativePath: 'draft.png' });
  assert.deepEqual(received, [
    '测试 image.png',
    '测试 image.png',
    '测试 image.png',
    '测试 image.png',
  ]);
  assert.equal(savedTarget, '测试 image.png');
});
