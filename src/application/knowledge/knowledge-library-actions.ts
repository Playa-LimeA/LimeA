import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { KnowledgeAccess } from './knowledge-access.ts';
import {
  type knowledgeBaseInputSchema,
  type knowledgeSearchInputSchema,
  KnowledgeError,
} from '../../shared/contracts/tools/knowledge.ts';
import { knowledgeId } from './knowledge-helpers.ts';
import { reply } from './knowledge-result.ts';

export async function executeBase(
  store: Pick<
    KnowledgeStore,
    | 'listKnowledgeBases'
    | 'getKnowledgeBase'
    | 'saveKnowledgeBase'
    | 'getKnowledgeBinding'
    | 'saveKnowledgeBinding'
  >,
  { baseFor, bound }: Pick<KnowledgeAccess, 'baseFor' | 'bound'>,
  input: ReturnType<typeof knowledgeBaseInputSchema.parse>,
  sessionId: string,
) {
  if (input.action === 'list')
    return reply(
      'KnowledgeBase',
      input.action,
      '可选择的本机知识库概要。',
      await store.listKnowledgeBases({
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit ?? 20,
      }),
    );
  if (input.action === 'create') {
    const baseId = knowledgeId('kb', sessionId, input.operationKey);
    const existing = await store.getKnowledgeBase(baseId);
    if (existing && (existing.name !== input.name || existing.purpose !== input.purpose))
      throw new KnowledgeError('knowledge-operation-conflict', '相同操作键已用于不同内容');
    const base =
      existing ??
      (await store.saveKnowledgeBase({
        base: {
          baseId,
          name: input.name,
          purpose: input.purpose,
          language: input.language,
          status: 'active',
          revision: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        expectedRevision: null,
      }));
    const binding = await store.getKnowledgeBinding({ sessionId, baseId });
    if (!binding || binding.revoked || binding.access !== 'write')
      await store.saveKnowledgeBinding({
        sessionId,
        baseId,
        access: 'write',
        revoked: false,
        revision: (binding?.revision ?? 0) + 1,
        updatedAt: Date.now(),
      });
    return reply('KnowledgeBase', input.action, '知识库已创建并可在本轮立即使用。', base, {
      baseId,
    });
  }
  if (input.action === 'select') {
    const base = await baseFor(input.baseId);
    const previous = await store.getKnowledgeBinding({ sessionId, baseId: input.baseId });
    await store.saveKnowledgeBinding({
      sessionId,
      baseId: input.baseId,
      access: input.access,
      revoked: false,
      revision: (previous?.revision ?? 0) + 1,
      updatedAt: Date.now(),
    });
    return reply('KnowledgeBase', input.action, `已选择知识库，权限：${input.access}。`, base, {
      baseId: input.baseId,
    });
  }
  const base = await bound(input.baseId, sessionId, input.action === 'update');
  if (input.action === 'get')
    return reply('KnowledgeBase', input.action, '知识库概要。', base, { baseId: base.baseId });
  const updated = await store.saveKnowledgeBase({
    base: {
      ...base,
      name: input.name ?? base.name,
      purpose: input.purpose,
      revision: base.revision + 1,
      updatedAt: Date.now(),
    },
    expectedRevision: input.expectedRevision,
  });
  return reply('KnowledgeBase', input.action, '知识库用途已更新。', updated, {
    baseId: base.baseId,
  });
}

export async function searchKnowledge(
  store: Pick<KnowledgeStore, 'searchKnowledge'>,
  bound: KnowledgeAccess['bound'],
  input: ReturnType<typeof knowledgeSearchInputSchema.parse>,
  sessionId: string,
) {
  await bound(input.baseId, sessionId);
  const result = await store.searchKnowledge({
    baseIds: [input.baseId],
    query: input.query,
    ...(input.kinds ? { kinds: input.kinds } : {}),
    ...(input.cursor ? { cursor: input.cursor } : {}),
    limit: input.limit ?? 8,
    scanLimit: 200,
    scanBytes: 256 * 1024,
  });
  return reply(
    'KnowledgeSearch',
    'search',
    result.complete
      ? '本次查询已结束；字面未命中不等于素材没有相关信息。'
      : '尚未查完，请使用 nextCursor 继续。',
    result,
    { baseId: input.baseId },
  );
}
