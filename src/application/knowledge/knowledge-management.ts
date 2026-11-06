import { randomUUID } from 'node:crypto';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type {
  KnowledgeBase,
  KnowledgePageRevision,
  KnowledgeSourceVersion,
} from '../../shared/contracts/knowledge.ts';
import {
  knowledgeRequestSchema,
  type KnowledgeRequest,
  type KnowledgeReply,
  type KnowledgeTextView,
} from '../../shared/contracts/knowledge-api.ts';
import { KnowledgeError } from '../../shared/contracts/tools/knowledge.ts';
import { boundedText, citationFor, requireKnowledge } from './knowledge-helpers.ts';

/** 本机管理界面访问受管知识对象；不接收文件路径、SQL 或模型执行请求。 */
export function createKnowledgeManagement({
  store,
  cancelRun,
  getSession,
}: {
  store: KnowledgeStore;
  cancelRun?: (runId: string) => Promise<unknown>;
  getSession?: (
    sessionId: string,
  ) => Promise<import('../../shared/contracts/chat.ts').ChatSession | null>;
}) {
  async function baseFor(baseId: string, write = false): Promise<KnowledgeBase> {
    const base = requireKnowledge(await store.getKnowledgeBase(baseId));
    if (base.status === 'deleting' || (write && base.status !== 'active'))
      throw new KnowledgeError('knowledge-base-unavailable');
    return base;
  }
  async function versionFor(baseId: string, versionId: string) {
    const version = requireKnowledge(await store.getKnowledgeSourceVersion(versionId));
    if (version.baseId !== baseId || version.status !== 'sealed')
      throw new KnowledgeError('knowledge-source-unavailable');
    const source = requireKnowledge(await store.getKnowledgeSource(version.sourceId));
    if (source.baseId !== baseId) throw new KnowledgeError('knowledge-source-unavailable');
    return { version, source };
  }
  function pdfInfo(version: KnowledgeSourceVersion, page = 1) {
    return version.format === 'pdf'
      ? { sourceVersionId: version.versionId, byteLength: version.byteLength, page }
      : undefined;
  }
  async function pauseTask(baseId: string, taskId: string) {
    const task = requireKnowledge(await store.getKnowledgeTask(taskId));
    if (task.baseId !== baseId) throw new KnowledgeError('knowledge-task-invalid');
    if (['completed', 'partial', 'cancelled'].includes(task.status)) return task;
    // 先保存业务暂停状态，让迟到的知识写入被仓储拒绝，再停止关联真实运行。
    const paused =
      task.status === 'paused'
        ? task
        : await store.updateKnowledgeTask({
            task: { ...task, status: 'paused', updatedAt: Date.now() },
            expectedGeneration: task.generation,
            expectedInputRevision: task.inputRevision,
          });
    if (cancelRun) for (const runId of task.runIds) await cancelRun(runId);
    return paused;
  }
  async function pauseBaseTasks(baseId: string) {
    let cursor: string | null = null;
    do {
      const tasks = await store.listKnowledgeTasks({
        baseId,
        limit: 50,
        ...(cursor ? { cursor } : {}),
      });
      for (const task of tasks.items) {
        await pauseTask(baseId, task.taskId);
        if (cancelRun && ['completed', 'partial', 'cancelled'].includes(task.status))
          for (const runId of task.runIds) await cancelRun(runId);
      }
      cursor = tasks.nextCursor;
    } while (cursor);
  }
  async function request(raw: KnowledgeRequest): Promise<KnowledgeReply> {
    const input = knowledgeRequestSchema.parse(raw);
    const reply = (value: Omit<KnowledgeReply, 'revision'>): KnowledgeReply => ({
      revision: Date.now(),
      ...value,
    });
    const pagination = (value: { cursor?: string | undefined; limit?: number | undefined }) => ({
      ...(value.cursor ? { cursor: value.cursor } : {}),
      ...(value.limit ? { limit: value.limit } : {}),
    });
    if (input.action === 'listBases')
      return reply({
        bases: await store.listKnowledgeBases({
          includeDisabled: true,
          ...(input.cursor ? { cursor: input.cursor } : {}),
          ...(input.limit ? { limit: input.limit } : {}),
        }),
      });
    if (input.action === 'createBase') {
      const now = Date.now();
      const base = await store.saveKnowledgeBase({
        base: {
          baseId: `base_${randomUUID().replaceAll('-', '')}`,
          name: input.name,
          purpose: input.purpose ?? '',
          language: 'zh-CN',
          status: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
        expectedRevision: null,
      });
      return reply({ base, result: base });
    }
    if (input.action === 'resolveCitation') {
      const citation = requireKnowledge(await store.resolveKnowledgeCitation(input.citationId));
      const base = await baseFor(citation.baseId);
      const { version, source } = await versionFor(citation.baseId, citation.versionId);
      const actual = await citationFor(store, citation.baseId, citation);
      if (
        actual.citationId !== citation.citationId ||
        actual.quoteHash !== citation.quoteHash ||
        actual.quote !== citation.quote
      )
        throw new KnowledgeError('knowledge-citation-invalid');
      const block = requireKnowledge(await store.getKnowledgeTextBlock(citation.blockId));
      const piece = boundedText(citation.quote, input.offset ?? 0, input.maxBytes ?? 16384);
      const pdf = pdfInfo(version, block.page ?? 1);
      const view: KnowledgeTextView = {
        title: source.name,
        text: piece.text,
        offset: input.offset ?? 0,
        nextOffset: piece.next,
        location: block.page
          ? `第 ${block.page} 页`
          : `第 ${(block.startLine ?? 1) + block.text.slice(0, citation.start + (input.offset ?? 0)).split('\n').length - 1} 行起`,
        versionLabel: new Date(version.createdAt).toLocaleString('zh-CN'),
        sourceVersionId: version.versionId,
        citationId: citation.citationId,
        baseId: base.baseId,
        status:
          base.status === 'disabled' || source.status === 'disabled'
            ? 'disabled'
            : source.currentVersionId === version.versionId
              ? 'current'
              : 'historical',
        kind: 'source',
        verified: true,
        ...(pdf ? { pdf } : {}),
      };
      return reply({ view });
    }
    const base = await baseFor(input.baseId);
    switch (input.action) {
      case 'getBase':
        return reply({ base });
      case 'updateBase': {
        const updated = await store.saveKnowledgeBase({
          base: {
            ...base,
            name: input.name ?? base.name,
            purpose: input.purpose ?? base.purpose,
            status:
              input.enabled === undefined ? base.status : input.enabled ? 'active' : 'disabled',
            revision: base.revision + 1,
            updatedAt: Date.now(),
          },
          expectedRevision: base.revision,
        });
        if (input.enabled === false) await pauseBaseTasks(updated.baseId);
        return reply({ result: updated });
      }
      case 'getDeleteImpact':
        return reply({ impact: await store.getKnowledgeDeleteImpact(base.baseId) });
      case 'deleteBase': {
        if (input.confirmName !== base.name)
          throw new KnowledgeError('knowledge-confirmation-mismatch');
        // Persist the unavailable state before stopping runs, so no new knowledge work can race deletion.
        if (base.status === 'active')
          await store.saveKnowledgeBase({
            base: {
              ...base,
              status: 'disabled',
              revision: base.revision + 1,
              updatedAt: Date.now(),
            },
            expectedRevision: base.revision,
          });
        await pauseBaseTasks(base.baseId);
        return reply({
          impact: await store.deleteKnowledgeBase({
            baseId: base.baseId,
            keepHumanPages: input.keepHumanPages ?? true,
            now: Date.now(),
          }),
        });
      }
      case 'listSources':
        return reply({
          sources: await store.listKnowledgeSources({ baseId: input.baseId, ...pagination(input) }),
        });
      case 'updateSource': {
        await baseFor(input.baseId, true);
        const source = requireKnowledge(await store.getKnowledgeSource(input.sourceId));
        if (source.baseId !== input.baseId)
          throw new KnowledgeError('knowledge-source-unavailable');
        return reply({
          result: await store.updateKnowledgeSourceStatus({
            sourceId: input.sourceId,
            status: input.enabled ? 'active' : 'disabled',
            now: Date.now(),
          }),
        });
      }
      case 'listSourceVersions': {
        const source = requireKnowledge(await store.getKnowledgeSource(input.sourceId));
        if (source.baseId !== input.baseId)
          throw new KnowledgeError('knowledge-source-unavailable');
        return reply({
          versions: await store.listKnowledgeSourceVersions({
            sourceId: input.sourceId,
            ...pagination(input),
          }),
        });
      }
      case 'readSourceBytes': {
        const { version } = await versionFor(input.baseId, input.sourceVersionId);
        if (input.offset >= version.byteLength || input.offset + input.length > version.byteLength)
          throw new KnowledgeError('knowledge-range-invalid');
        const bytes = await store.readKnowledgeSourceBytes({
          versionId: version.versionId,
          offset: input.offset,
          length: input.length,
        });
        return reply({
          bytes: {
            base64: Buffer.from(bytes).toString('base64'),
            offset: input.offset,
            totalBytes: version.byteLength,
          },
        });
      }
      case 'readSource': {
        const { version, source } = await versionFor(input.baseId, input.sourceVersionId);
        const extraction = (await store.listKnowledgeExtractions(version.versionId)).find(
          (item) => item.current,
        );
        if (!extraction) throw new KnowledgeError('knowledge-extraction-unavailable');
        const range = await store.readKnowledgeTextRange({
          extractionId: extraction.extractionId,
          offset: input.offset ?? 0,
          maxBytes: input.maxBytes ?? 16384,
        });
        const pdf = pdfInfo(version, range.page ?? 1);
        return reply({
          view: {
            title: source.name,
            text: range.text,
            offset: input.offset ?? 0,
            nextOffset: range.nextOffset,
            location: range.page ? `第 ${range.page} 页` : `第 ${range.startLine ?? 1} 行起`,
            versionLabel: new Date(version.createdAt).toLocaleString('zh-CN'),
            sourceVersionId: version.versionId,
            baseId: input.baseId,
            limitations: extraction.limitations,
            status:
              base.status === 'disabled' || source.status === 'disabled'
                ? 'disabled'
                : source.currentVersionId === version.versionId
                  ? 'current'
                  : 'historical',
            kind: 'source',
            verified: false,
            ...(pdf ? { pdf } : {}),
          },
        });
      }
      case 'listPages':
        return reply({
          pages: await store.listKnowledgePages({ baseId: input.baseId, ...pagination(input) }),
        });
      case 'readPage': {
        const page = requireKnowledge(
          await store.getKnowledgePage({
            pageId: input.pageId,
            ...(input.revisionId ? { revisionId: input.revisionId } : {}),
          }),
        );
        if (page.baseId !== input.baseId) throw new KnowledgeError('knowledge-page-unavailable');
        const current = requireKnowledge(await store.getKnowledgePage({ pageId: input.pageId }));
        const piece = boundedText(page.content, input.offset ?? 0, input.maxBytes ?? 16384);
        return reply({
          view: {
            title: page.title,
            text: piece.text,
            offset: input.offset ?? 0,
            nextOffset: piece.next,
            location: `字符 ${input.offset ?? 0}–${piece.end}`,
            versionLabel: new Date(page.createdAt).toLocaleString('zh-CN'),
            status:
              base.status === 'disabled'
                ? 'disabled'
                : current.revisionId === page.revisionId
                  ? 'current'
                  : 'historical',
            kind: 'page',
            verified: false,
            citations: page.citations.map((citation) => ({
              citationId: citation.citationId,
              label: citation.quote.slice(0, 120),
            })),
            baseId: input.baseId,
          },
        });
      }
      case 'listPageVersions': {
        const page = requireKnowledge(await store.getKnowledgePage({ pageId: input.pageId }));
        if (page.baseId !== input.baseId) throw new KnowledgeError('knowledge-page-unavailable');
        return reply({
          pageVersions: await store.listKnowledgePageVersions({
            pageId: input.pageId,
            ...pagination(input),
          }),
        });
      }
      case 'savePage': {
        await baseFor(input.baseId, true);
        const page = requireKnowledge(await store.getKnowledgePage({ pageId: input.pageId }));
        if (page.baseId !== input.baseId) throw new KnowledgeError('knowledge-page-unavailable');
        // 人工修改不假装继续拥有旧正文的证据，旧版本仍保留原引用。
        const saved: KnowledgePageRevision = await store.saveKnowledgeHumanPage({
          pageId: input.pageId,
          baseId: input.baseId,
          expectedRevision: input.expectedRevision,
          title: input.title,
          content: input.body,
          citations: [],
          now: Date.now(),
        });
        return reply({ result: { pageId: saved.pageId, revisionId: saved.revisionId } });
      }
      case 'acceptDraft': {
        await baseFor(input.baseId, true);
        const draft = requireKnowledge(await store.getKnowledgeChangeSet(input.draftId));
        if (
          draft.baseId !== input.baseId ||
          draft.candidates.some(
            (candidate) => candidate.expectedRevision !== input.expectedRevision,
          )
        )
          throw new KnowledgeError('knowledge-conflict');
        return reply({
          result: await store.publishKnowledgeChangeSet({
            changeSetId: draft.changeSetId,
            approveReview: true,
            now: Date.now(),
          }),
        });
      }
      case 'listTasks':
        return reply({
          tasks: await store.listKnowledgeTasks({ baseId: input.baseId, ...pagination(input) }),
        });
      case 'readTask': {
        const task = requireKnowledge(await store.getKnowledgeTask(input.taskId));
        if (task.baseId !== input.baseId) throw new KnowledgeError('knowledge-task-invalid');
        const checkpoints = await store.listKnowledgeCheckpoints({
          taskId: input.taskId,
          ...pagination(input),
        });
        const session = getSession ? await getSession(task.sessionId) : null;
        return reply({
          task,
          checkpoints,
          taskSession: session
            ? { sessionId: session.sessionId, conversationMode: session.conversationMode ?? 'work' }
            : null,
        });
      }
      case 'pauseTask':
        return reply({ task: await pauseTask(input.baseId, input.taskId) });
      case 'search':
        return reply({
          search: await store.searchKnowledge({
            baseIds: [input.baseId],
            query: input.query,
            ...(input.cursor ? { cursor: input.cursor } : {}),
            ...(input.limit ? { limit: input.limit } : {}),
          }),
        });
    }
  }
  return { request };
}
