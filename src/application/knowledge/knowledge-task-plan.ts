import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { KnowledgeTask, KnowledgeRange } from '../../shared/contracts/knowledge.ts';
import {
  KnowledgeError,
  type knowledgeTaskInputSchema,
} from '../../shared/contracts/tools/knowledge.ts';
import { requireKnowledge } from './knowledge-helpers.ts';

type PlanInput = Extract<ReturnType<typeof knowledgeTaskInputSchema.parse>, { action: 'plan' }>;

type PlanStore = Pick<
  KnowledgeStore,
  | 'getKnowledgeManifest'
  | 'listKnowledgeManifestEntries'
  | 'listKnowledgeCheckpoints'
  | 'getKnowledgeSourceVersion'
  | 'listKnowledgeExtractions'
  | 'listKnowledgeTextBlocks'
>;

async function collectManifestVersions(
  store: Pick<PlanStore, 'getKnowledgeManifest' | 'listKnowledgeManifestEntries'>,
  baseId: string,
  input: PlanInput,
  signal: AbortSignal,
) {
  const versions = new Set(input.versionIds);
  const issues: string[] = [];
  for (const manifestId of input.manifestIds) {
    signal.throwIfAborted();
    const manifest = requireKnowledge(await store.getKnowledgeManifest(manifestId));
    if (manifest.baseId !== baseId || manifest.status !== 'scanned')
      throw new KnowledgeError('knowledge-manifest-incomplete', '清单尚未完成扫描');
    let cursor: string | undefined;
    do {
      signal.throwIfAborted();
      const entries = await store.listKnowledgeManifestEntries({
        manifestId,
        ...(cursor ? { cursor } : {}),
        limit: 100,
      });
      for (const entry of entries.items) {
        if (entry.versionId) versions.add(entry.versionId);
        if (entry.status !== 'imported' && entry.reason !== 'directory-traversal')
          issues.push(`${entry.relativePath}: ${entry.status} ${entry.reason ?? ''}`);
      }
      cursor = entries.nextCursor ?? undefined;
    } while (cursor);
  }
  return { versions, issues };
}

export async function collectTaskPlan(
  store: PlanStore,
  task: KnowledgeTask,
  input: PlanInput,
  signal: AbortSignal,
) {
  if ((await store.listKnowledgeCheckpoints({ taskId: task.taskId, limit: 1 })).items.length)
    throw new KnowledgeError('knowledge-plan-frozen', '已有处理成果，改变输入范围应创建新任务');
  const { versions, issues } = await collectManifestVersions(store, task.baseId, input, signal);
  const usableVersions: string[] = [];
  const ranges: KnowledgeRange[] = [];
  for (const versionId of versions) {
    signal.throwIfAborted();
    const version = requireKnowledge(await store.getKnowledgeSourceVersion(versionId));
    if (version.baseId !== task.baseId) throw new KnowledgeError('knowledge-source-invalid');
    if (version.status !== 'sealed') {
      issues.push(`${versionId}: 原文尚未完整保存`);
      continue;
    }
    const extraction = (await store.listKnowledgeExtractions(versionId)).find(
      (value) => value.current,
    );
    if (!extraction || extraction.status === 'extracting' || extraction.status === 'failed') {
      issues.push(`${versionId}: 素材文字尚未提取完成`);
      continue;
    }
    usableVersions.push(versionId);
    issues.push(
      ...extraction.limitations
        .filter(
          (issue) => !['pdf-text-order-may-differ', 'visual-content-not-extracted'].includes(issue),
        )
        .map((issue) => `${versionId}: ${issue}`),
    );
    let cursor: string | undefined;
    do {
      signal.throwIfAborted();
      const page = await store.listKnowledgeTextBlocks({
        extractionId: extraction.extractionId,
        ...(cursor ? { cursor } : {}),
        limit: 100,
      });
      for (const block of page.items) {
        if (block.status === 'text' && block.text.length)
          ranges.push({
            versionId,
            extractionId: extraction.extractionId,
            blockId: block.blockId,
            start: 0,
            end: block.text.length,
          });
        else issues.push(`${versionId} 第 ${block.page ?? block.ordinal} 部分: ${block.status}`);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  return { ranges, usableVersions, issues };
}
