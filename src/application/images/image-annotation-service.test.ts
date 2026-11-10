import assert from 'node:assert/strict';
import test from 'node:test';
import { createImageAnnotationService } from './image-annotation-service.ts';
import type { AnnotationDocument } from '../../shared/contracts/image-annotation.ts';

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
