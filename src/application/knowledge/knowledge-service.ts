import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { ModelMessage } from 'ai';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import type {
  KnowledgeBase,
  KnowledgeCitation,
  KnowledgeTask,
  KnowledgeRange,
  KnowledgeRetrievalReceipt,
  KnowledgePageCandidate,
} from '../../shared/contracts/knowledge.ts';
import {
  knowledgeBaseInputSchema,
  knowledgeImportInputSchema,
  knowledgeReadInputSchema,
  knowledgeSearchInputSchema,
  knowledgeTaskInputSchema,
  knowledgeWritePageInputSchema,
  KnowledgeError,
  KNOWLEDGE_CURATION_RULES,
  type KnowledgeToolInput,
  type KnowledgeToolName,
  type KnowledgeToolResult,
} from '../../shared/contracts/tools/knowledge.ts';
import { createKnowledgeImporter } from './knowledge-import.ts';
import {
  boundedText,
  citationFor,
  fingerprint,
  jsonData,
  knowledgeId,
  requireKnowledge,
} from './knowledge-helpers.ts';

type Approval = (
  path: string,
  automatic: boolean,
  kind: NonNullable<ToolApproval['kind']>,
  access: 'read' | 'write',
) => Promise<void>;
export function createKnowledgeService(options: {
  store: KnowledgeStore & Pick<ConversationStore, 'getRun' | 'listRunScopes' | 'getToolExecution'>;
  importer: ReturnType<typeof createKnowledgeImporter>;
}) {
  const { store, importer } = options;
  async function baseFor(baseId: string, includeDisabled = false): Promise<KnowledgeBase> {
    const base = requireKnowledge(await store.getKnowledgeBase(baseId), '知识库不存在');
    if (base.status === 'deleting' || (!includeDisabled && base.status !== 'active'))
      throw new KnowledgeError('knowledge-base-disabled', '知识库已停用或正在删除');
    return base;
  }
  async function bound(baseId: string, sessionId: string, write = false) {
    const base = await baseFor(baseId);
    const binding = await store.getKnowledgeBinding({ baseId, sessionId });
    if (!binding || binding.revoked || (write && binding.access !== 'write'))
      throw new KnowledgeError(
        'knowledge-access-denied',
        '请先通过 KnowledgeBase select 为当前会话选择并授权该知识库',
      );
    return base;
  }
  async function taskFor(baseId: string, taskId: string, scope: ToolScope, write = true) {
    await bound(baseId, requireKnowledge(scope.sessionId), write);
    const task = requireKnowledge(await store.getKnowledgeTask(taskId), '整理任务不存在');
    if (task.baseId !== baseId || task.sessionId !== scope.sessionId)
      throw new KnowledgeError('knowledge-task-scope', '任务不属于当前会话和知识库');
    if (write && (task.status !== 'active' || task.runIds.at(-1) !== scope.runId))
      throw new KnowledgeError('knowledge-task-paused', '任务未在当前运行激活，请先读取并 resume');
    return task;
  }
  function reply(
    tool: KnowledgeToolName,
    action: string,
    summary: string,
    data?: unknown,
    rest: Partial<KnowledgeToolResult> = {},
  ): KnowledgeToolResult {
    return {
      type: 'knowledge',
      tool,
      action,
      summary,
      ...(data === undefined ? {} : { data: jsonData(data) }),
      ...rest,
    };
  }
  function taskSummary(task: KnowledgeTask) {
    const { ranges, runIds, versionIds, manifestIds, ...summary } = task;
    return {
      ...summary,
      exclusions: summary.exclusions.slice(0, 10).map((value) => boundedText(value, 0, 256).text),
      issues: summary.issues.slice(0, 10).map((value) => boundedText(value, 0, 256).text),
      issueCount: summary.issues.length,
      rangeCount: ranges.length,
      sourceCount: versionIds.length,
      manifestCount: manifestIds.length,
      currentRunId: runIds.at(-1) ?? null,
    };
  }
  async function receipt(
    scope: ToolScope,
    value: Omit<KnowledgeRetrievalReceipt, 'receiptId' | 'sessionId' | 'runId' | 'createdAt'>,
  ) {
    return store.saveKnowledgeReceipt({
      ...value,
      receiptId: randomUUID(),
      sessionId: requireKnowledge(scope.sessionId),
      runId: scope.runId ?? null,
      createdAt: Date.now(),
    });
  }
  async function read(
    input: ReturnType<typeof knowledgeReadInputSchema.parse>,
    scope: ToolScope,
  ): Promise<KnowledgeToolResult> {
    await bound(input.baseId, requireKnowledge(scope.sessionId));
    if ('taskId' in input && input.taskId) await taskFor(input.baseId, input.taskId, scope, false);
    const maxBytes = Math.min(
      input.maxBytes ?? 8192,
      Math.max(0, (scope.knowledgeBudgetBytes ?? 98304) - 4096),
    );
    if (maxBytes < 256)
      throw new KnowledgeError(
        'knowledge-context-budget',
        '当前知识工作集已满，请先保存已读范围的检查点；普通问答可结束本轮后继续。',
      );
    if (input.target === 'operation') {
      const execution = requireKnowledge(await store.getToolExecution(input.executionId));
      const owner = requireKnowledge(await store.getRun(execution.runId));
      const savedInput = execution.input as Record<string, unknown> | undefined;
      if (
        owner.sessionId !== scope.sessionId ||
        !execution.name.startsWith('Knowledge') ||
        savedInput?.baseId !== input.baseId
      )
        throw new KnowledgeError('knowledge-access-denied');
      const snapshot = JSON.stringify({
        executionId: execution.executionId,
        name: execution.name,
        status: execution.status,
        input: execution.input,
        result: execution.result,
        errorCode: execution.errorCode,
        errorMessage: execution.errorMessage,
      });
      const slice = boundedText(snapshot, input.start ?? 0, maxBytes);
      return reply(
        'KnowledgeRead',
        'operation',
        '原始执行记录；失败或未知不证明没有副作用，重试前核对业务回执。',
        { executionId: execution.executionId, status: execution.status, nextStart: slice.next },
        { baseId: input.baseId, content: slice.text },
      );
    }
    let body: string;
    let ranges: KnowledgeRange[] = [];
    let citations: KnowledgeCitation[] = [];
    let kind: KnowledgeRetrievalReceipt['kind'] = 'source';
    let pageId: string | null = null;
    let revisionId: string | null = null;
    let checkpointId: string | null = null;
    let pageRange: KnowledgeRetrievalReceipt['pageRange'];
    let data: Record<string, unknown>;
    if (input.target === 'source') {
      const version = requireKnowledge(await store.getKnowledgeSourceVersion(input.versionId));
      if (version.baseId !== input.baseId || version.status !== 'sealed')
        throw new KnowledgeError('knowledge-source-invalid');
      const extraction = input.extractionId
        ? requireKnowledge(await store.getKnowledgeExtraction(input.extractionId))
        : requireKnowledge(
            (await store.listKnowledgeExtractions(version.versionId)).find(
              (value) => value.current,
            ),
          );
      if (extraction.versionId !== version.versionId)
        throw new KnowledgeError('knowledge-extraction-invalid');
      const listed = input.blockId
        ? null
        : await store.listKnowledgeTextBlocks({
            extractionId: extraction.extractionId,
            ...(input.cursor ? { cursor: input.cursor } : {}),
            limit: 1,
          });
      const block = input.blockId
        ? requireKnowledge(await store.getKnowledgeTextBlock(input.blockId))
        : requireKnowledge(listed?.items[0], '此范围没有文本块');
      if (block.extractionId !== extraction.extractionId)
        throw new KnowledgeError('knowledge-block-invalid');
      const slice = boundedText(block.text, input.start ?? 0, maxBytes);
      const following =
        slice.next === null && input.blockId
          ? await store.listKnowledgeTextBlocks({
              extractionId: extraction.extractionId,
              cursor: block.blockId,
              limit: 1,
            })
          : null;
      body = slice.text;
      if (slice.end > (input.start ?? 0)) {
        const range = {
          versionId: version.versionId,
          extractionId: extraction.extractionId,
          blockId: block.blockId,
          start: input.start ?? 0,
          end: slice.end,
        };
        ranges = [range];
        citations = [await citationFor(store, input.baseId, range)];
      }
      data = {
        versionId: version.versionId,
        extractionId: extraction.extractionId,
        blockId: block.blockId,
        range: ranges[0] ?? null,
        page: block.page,
        startLine: block.startLine,
        status: block.status,
        limitations: extraction.limitations,
        next:
          slice.next !== null
            ? { blockId: block.blockId, start: slice.next }
            : listed?.nextCursor
              ? { cursor: listed.nextCursor }
              : following?.items.length
                ? { cursor: block.blockId }
                : null,
      };
    } else if (input.target === 'page') {
      const page = requireKnowledge(
        await store.getKnowledgePage({
          pageId: input.pageId,
          ...(input.revisionId ? { revisionId: input.revisionId } : {}),
        }),
      );
      if (page.baseId !== input.baseId) throw new KnowledgeError('knowledge-access-denied');
      const slice = boundedText(page.content, input.start ?? 0, maxBytes);
      body = slice.text;
      citations = page.citations;
      kind = 'page';
      pageId = page.pageId;
      revisionId = page.revisionId;
      pageRange = { start: input.start ?? 0, end: slice.end, totalLength: page.content.length };
      data = {
        pageId,
        revisionId,
        title: page.title,
        start: input.start ?? 0,
        end: slice.end,
        totalLength: page.content.length,
        nextStart: slice.next,
        author: page.author,
        evidence: 'knowledge-page-not-original-recheck',
      };
    } else if (input.target === 'checkpoint') {
      const point = requireKnowledge(await store.getKnowledgeCheckpoint(input.checkpointId));
      if (point.baseId !== input.baseId) throw new KnowledgeError('knowledge-access-denied');
      const slice = boundedText(point.note, input.start ?? 0, maxBytes);
      body = slice.text;
      citations = point.citations;
      kind = 'checkpoint';
      checkpointId = point.checkpointId;
      data = {
        checkpointId,
        nextStart: slice.next,
        evidence: 'saved-material-note-not-original-recheck',
      };
    } else if (input.target === 'citation') {
      const citation = requireKnowledge(await store.resolveKnowledgeCitation(input.citationId));
      if (citation.baseId !== input.baseId) throw new KnowledgeError('knowledge-access-denied');
      const slice = boundedText(citation.quote, 0, maxBytes);
      const range = {
        versionId: citation.versionId,
        extractionId: citation.extractionId,
        blockId: citation.blockId,
        start: citation.start,
        end: citation.start + slice.end,
      };
      body = slice.text;
      ranges = [range];
      citations = [await citationFor(store, input.baseId, range)];
      data = {
        range,
        next:
          slice.next === null
            ? null
            : {
                target: 'source',
                versionId: range.versionId,
                blockId: range.blockId,
                start: range.end,
              },
      };
    } else {
      const previous = requireKnowledge(await store.getKnowledgeReceipt(input.receiptId));
      if (previous.baseId !== input.baseId || previous.sessionId !== scope.sessionId)
        throw new KnowledgeError('knowledge-access-denied');
      const slice = boundedText(previous.content, input.start ?? 0, maxBytes);
      body = slice.text;
      kind = previous.kind;
      pageId = previous.pageId;
      revisionId = previous.revisionId;
      checkpointId = previous.checkpointId;
      if (previous.pageRange)
        pageRange = {
          start: previous.pageRange.start + (input.start ?? 0),
          end: previous.pageRange.start + slice.end,
          totalLength: previous.pageRange.totalLength,
        };
      if (previous.kind === 'source' && previous.ranges.length === 1) {
        const range = previous.ranges[0]!;
        ranges = [
          { ...range, start: range.start + (input.start ?? 0), end: range.start + slice.end },
        ];
        if (body) citations = [await citationFor(store, input.baseId, ranges[0]!)];
      } else citations = previous.citations;
      data = {
        originalReceiptId: previous.receiptId,
        nextStart: slice.next,
        start: input.start ?? 0,
        end: slice.end,
        totalLength: previous.content.length,
      };
    }
    const saved = await receipt(scope, {
      baseId: input.baseId,
      taskId: input.taskId ?? null,
      kind,
      ranges,
      pageId,
      revisionId,
      checkpointId,
      ...(pageRange ? { pageRange } : {}),
      content: body,
      citations,
    });
    return reply(
      'KnowledgeRead',
      input.target,
      '已返回指定版本的有界内容；需要更多内容时使用继续位置。',
      data,
      {
        baseId: input.baseId,
        ...(input.taskId ? { taskId: input.taskId } : {}),
        content: body,
        receiptId: saved.receiptId,
        citationIds: citations.map((value) => value.citationId).slice(0, 100),
      },
    );
  }

  async function execute(
    name: KnowledgeToolName,
    raw: KnowledgeToolInput,
    scope: ToolScope,
  ): Promise<KnowledgeToolResult> {
    scope.signal.throwIfAborted();
    const sessionId = requireKnowledge(scope.sessionId);
    if (name === 'KnowledgeBase') {
      const input = knowledgeBaseInputSchema.parse(raw);
      if (input.action === 'list')
        return reply(
          name,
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
        return reply(name, input.action, '知识库已创建并可在本轮立即使用。', base, { baseId });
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
        return reply(name, input.action, `已选择知识库，权限：${input.access}。`, base, {
          baseId: input.baseId,
        });
      }
      const base = await bound(input.baseId, sessionId, input.action === 'update');
      if (input.action === 'get')
        return reply(name, input.action, '知识库概要。', base, { baseId: base.baseId });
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
      return reply(name, input.action, '知识库用途已更新。', updated, { baseId: base.baseId });
    }
    if (name === 'KnowledgeRead') return read(knowledgeReadInputSchema.parse(raw), scope);
    if (name === 'KnowledgeSearch') {
      const input = knowledgeSearchInputSchema.parse(raw);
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
        name,
        'search',
        result.complete
          ? '本次查询已结束；字面未命中不等于素材没有相关信息。'
          : '尚未查完，请使用 nextCursor 继续。',
        result,
        { baseId: input.baseId },
      );
    }
    if (name === 'KnowledgeImport') {
      const input = knowledgeImportInputSchema.parse(raw);
      await bound(input.baseId, sessionId, input.action !== 'status');
      if ('taskId' in input && input.taskId) await taskFor(input.baseId, input.taskId, scope);
      if (input.action === 'status') {
        const data = input.manifestId
          ? await importer.status({
              baseId: input.baseId,
              manifestId: input.manifestId,
              ...(input.cursor ? { cursor: input.cursor } : {}),
              limit: input.limit ?? 20,
            })
          : await store.listKnowledgeManifests({
              baseId: input.baseId,
              ...(input.cursor ? { cursor: input.cursor } : {}),
              limit: input.limit ?? 20,
            });
        return reply(name, input.action, '完整清单和导入状态以数据库记录为准。', data, {
          baseId: input.baseId,
        });
      }
      if (input.action === 'extract') {
        const data = await importer.extract(
          { baseId: input.baseId, manifestId: input.manifestId, entryId: input.entryId },
          scope.signal,
        );
        return reply(name, input.action, '已从受管原文重新提取文字，外部原路径无需存在。', data, {
          baseId: input.baseId,
        });
      }
      const approvedPath = requireKnowledge(scope.knowledgeApprovedPath, '缺少本次导入路径授权');
      if (input.action === 'scan') {
        const data = await importer.scan(
          {
            baseId: input.baseId,
            approvedPath,
            operationKey: `${sessionId}:${input.operationKey}`,
            ...(input.manifestId ? { manifestId: input.manifestId } : {}),
            recursive: input.recursive,
            limit: 20,
          },
          scope.signal,
        );
        return reply(
          name,
          input.action,
          data.scanComplete
            ? '目录扫描已完成，可分批导入清单。'
            : '扫描尚未结束，使用同一 manifestId 继续 scan。',
          { ...data, manifest: { ...data.manifest, pendingDirectories: undefined } },
          { baseId: input.baseId },
        );
      }
      const data = await importer.import(
        {
          baseId: input.baseId,
          manifestId: input.manifestId,
          approvedPath,
          ...(input.entryIds ? { entryIds: input.entryIds } : {}),
          ...(input.sourceId ? { sourceId: input.sourceId } : {}),
          ...(input.retryFailed !== undefined ? { retryFailed: input.retryFailed } : {}),
          limit: 10,
        },
        scope.signal,
      );
      return reply(
        name,
        input.action,
        '原文与提取结果已登记；请检查失败项，并继续剩余导入。',
        data,
        { baseId: input.baseId },
      );
    }
    if (name === 'KnowledgeTask') {
      const input = knowledgeTaskInputSchema.parse(raw);
      await bound(input.baseId, sessionId, !['list', 'get'].includes(input.action));
      if (input.action === 'list') {
        const result = await store.listKnowledgeTasks({
          baseId: input.baseId,
          ...(input.cursor ? { cursor: input.cursor } : {}),
          limit: input.limit ?? 10,
        });
        return reply(
          name,
          input.action,
          '整理任务概要；详情和待处理范围可继续读取。',
          {
            ...result,
            items: result.items.filter((task) => task.sessionId === sessionId).map(taskSummary),
          },
          { baseId: input.baseId },
        );
      }
      if (input.action === 'create') {
        const taskId = knowledgeId('kt', sessionId, input.baseId, input.operationKey);
        const previous = await store.getKnowledgeTask(taskId);
        if (previous && previous.goal !== input.goal)
          throw new KnowledgeError('knowledge-operation-conflict');
        const task =
          previous ??
          (await store.createKnowledgeTask({
            taskId,
            baseId: input.baseId,
            sessionId,
            goal: input.goal,
            status: 'active',
            generation: 1,
            inputRevision: 1,
            ruleVersion: 'knowledge-v1',
            manifestIds: [],
            versionIds: [],
            ranges: [],
            exclusions: [],
            runIds: [requireKnowledge(scope.runId)],
            issues: ['尚未规划素材范围'],
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }));
        return reply(
          name,
          input.action,
          '任务已保存；导入后调用 plan 固定负责范围。',
          taskSummary(task),
          { baseId: input.baseId, taskId },
        );
      }
      const task = await taskFor(
        input.baseId,
        input.taskId,
        scope,
        !['get', 'resume'].includes(input.action),
      );
      if (input.action === 'get') {
        if (input.section === 'changes') {
          const page = await store.listKnowledgeChangeSets({
            taskId: task.taskId,
            ...(input.cursor ? { cursor: input.cursor } : {}),
            limit: input.limit ?? 10,
          });
          return reply(
            name,
            input.action,
            '变更组分页；通过 KnowledgeWritePage get 回查草稿正文。',
            {
              ...page,
              items: page.items.map((value) => ({
                changeSetId: value.changeSetId,
                status: value.status,
                revisionIds: value.revisionIds,
                error: value.error,
                pageIds: value.candidates.map((candidate) => candidate.pageId),
              })),
            },
            { baseId: task.baseId, taskId: task.taskId },
          );
        }
        if (input.section === 'ranges') {
          const covered: KnowledgeRange[] = [];
          const pointIds: string[] = [];
          let pointCursor: string | undefined;
          do {
            scope.signal.throwIfAborted();
            const points = await store.listKnowledgeCheckpoints({
              taskId: task.taskId,
              ...(pointCursor ? { cursor: pointCursor } : {}),
              limit: 100,
            });
            for (const point of points.items)
              if (point.inputRevision === task.inputRevision) {
                covered.push(...point.ranges);
                pointIds.push(point.checkpointId);
              }
            pointCursor = points.nextCursor ?? undefined;
          } while (pointCursor);
          const missing = (range: KnowledgeRange): KnowledgeRange[] => {
            let start = range.start;
            const remaining: KnowledgeRange[] = [];
            for (const part of covered
              .filter(
                (value) =>
                  value.blockId === range.blockId &&
                  value.extractionId === range.extractionId &&
                  value.versionId === range.versionId,
              )
              .sort((a, b) => a.start - b.start)) {
              if (part.start > start)
                remaining.push({ ...range, start, end: Math.min(part.start, range.end) });
              start = Math.max(start, part.end);
              if (start >= range.end) break;
            }
            if (start < range.end) remaining.push({ ...range, start });
            return remaining;
          };
          const items = input.pendingOnly
            ? task.ranges.flatMap(missing)
            : task.ranges.map((range) => ({ ...range, covered: missing(range).length === 0 }));
          const revision = fingerprint([
            task.taskId,
            task.inputRevision,
            input.pendingOnly,
            pointIds,
          ]);
          const [position, cursorRevision] = (input.cursor ?? '0').split(':');
          const offset = Number(position);
          if (
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            (input.cursor && cursorRevision !== revision)
          )
            throw new KnowledgeError(
              'knowledge-cursor-invalid',
              '处理范围发生变化，请从首页重新查询待处理范围',
            );
          const limit = input.limit ?? 20;
          const ranges = items.slice(offset, offset + limit);
          return reply(
            name,
            input.action,
            '任务负责范围分页，已处理状态以检查点为准。',
            {
              taskId: task.taskId,
              items: ranges,
              nextCursor:
                offset + ranges.length < items.length
                  ? `${offset + ranges.length}:${revision}`
                  : null,
            },
            { baseId: task.baseId, taskId: task.taskId },
          );
        }
        const checkpoints = await store.listKnowledgeCheckpoints({
          taskId: task.taskId,
          ...(input.cursor ? { cursor: input.cursor } : {}),
          limit: input.limit ?? 10,
        });
        const changes = await store.listKnowledgeChangeSets({ taskId: task.taskId, limit: 10 });
        return reply(
          name,
          input.action,
          '任务与已保存成果；读取 checkpoint 可查看材料笔记。',
          {
            task: taskSummary(task),
            checkpoints: {
              ...checkpoints,
              items: checkpoints.items.map((point) => ({
                checkpointId: point.checkpointId,
                note: boundedText(point.note, 0, 512).text,
                rangeCount: point.ranges.length,
                pageIds: point.pageIds,
              })),
            },
            changes: changes.items.map((change) => ({
              changeSetId: change.changeSetId,
              status: change.status,
              revisionIds: change.revisionIds,
              error: change.error,
            })),
            plannedRanges: task.ranges.slice(0, 20),
            rangeCount: task.ranges.length,
          },
          { baseId: input.baseId, taskId: task.taskId },
        );
      }
      if (input.action === 'resume') {
        if (['completed', 'partial', 'cancelled'].includes(task.status))
          throw new KnowledgeError(
            'knowledge-task-terminal',
            '已完成、部分完成或取消的任务不能继续；请明确创建新的整理任务',
          );
        const lastRun = task.runIds.at(-1);
        if (
          lastRun &&
          lastRun !== scope.runId &&
          (await store.getRun(lastRun))?.status === 'running'
        )
          throw new KnowledgeError('knowledge-task-busy', '此任务仍在另一个运行中');
        const updated = await store.updateKnowledgeTask({
          task: {
            ...task,
            status: 'active',
            generation:
              task.status === 'active' && task.runIds.at(-1) === scope.runId
                ? task.generation
                : task.generation + 1,
            runIds: [...new Set([...task.runIds, requireKnowledge(scope.runId)])],
            updatedAt: Date.now(),
          },
          expectedGeneration: task.generation,
          expectedInputRevision: task.inputRevision,
        });
        return reply(
          name,
          input.action,
          '已恢复本次任务；先核对已保存检查点与未决变更。',
          taskSummary(updated),
          { baseId: input.baseId, taskId: task.taskId },
        );
      }
      if (input.action === 'pause') {
        const updated = await store.updateKnowledgeTask({
          task: { ...task, status: 'paused', updatedAt: Date.now() },
          expectedGeneration: task.generation,
          expectedInputRevision: task.inputRevision,
        });
        return reply(
          name,
          input.action,
          '已保存暂停状态，后续写入需 resume。',
          taskSummary(updated),
          { taskId: task.taskId, baseId: task.baseId },
        );
      }
      if (input.action === 'finish') {
        const result = await store.finishKnowledgeTask({
          taskId: task.taskId,
          generation: task.generation,
          now: Date.now(),
        });
        return reply(
          name,
          input.action,
          result.task.status === 'completed'
            ? '本次明确范围已完成。'
            : '仍有未覆盖范围或待处理事项，不能宣称全文完成。',
          {
            task: taskSummary(result.task),
            issues: result.issues.slice(0, 30),
            uncovered: result.uncovered.slice(0, 20),
            uncoveredCount: result.uncovered.length,
          },
          { baseId: task.baseId, taskId: task.taskId },
        );
      }
      if (input.action === 'plan') {
        if ((await store.listKnowledgeCheckpoints({ taskId: task.taskId, limit: 1 })).items.length)
          throw new KnowledgeError(
            'knowledge-plan-frozen',
            '已有处理成果，改变输入范围应创建新任务',
          );
        const versions = new Set(input.versionIds);
        const usableVersions: string[] = [];
        const issues: string[] = [];
        for (const manifestId of input.manifestIds) {
          scope.signal.throwIfAborted();
          const manifest = requireKnowledge(await store.getKnowledgeManifest(manifestId));
          if (manifest.baseId !== task.baseId || manifest.status !== 'scanned')
            throw new KnowledgeError('knowledge-manifest-incomplete', '清单尚未完成扫描');
          let cursor: string | undefined;
          do {
            scope.signal.throwIfAborted();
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
        const ranges: KnowledgeRange[] = [];
        for (const versionId of versions) {
          scope.signal.throwIfAborted();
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
                (issue) =>
                  !['pdf-text-order-may-differ', 'visual-content-not-extracted'].includes(issue),
              )
              .map((issue) => `${versionId}: ${issue}`),
          );
          let cursor: string | undefined;
          do {
            scope.signal.throwIfAborted();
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
              else
                issues.push(`${versionId} 第 ${block.page ?? block.ordinal} 部分: ${block.status}`);
            }
            cursor = page.nextCursor ?? undefined;
          } while (cursor);
        }
        scope.signal.throwIfAborted();
        const updated = await store.updateKnowledgeTask({
          task: {
            ...task,
            inputRevision: task.inputRevision + 1,
            manifestIds: input.manifestIds,
            versionIds: usableVersions,
            ranges,
            exclusions: issues,
            issues,
            updatedAt: Date.now(),
          },
          expectedGeneration: task.generation,
          expectedInputRevision: task.inputRevision,
        });
        return reply(
          name,
          input.action,
          '已固定全部可提取范围；使用 KnowledgeRead 逐块阅读并保存检查点。',
          { task: taskSummary(updated), ranges: ranges.slice(0, 20) },
          { baseId: task.baseId, taskId: task.taskId },
        );
      }
      const ranges = input.ranges;
      const citations = await Promise.all(
        ranges
          .filter((range) => range.end > range.start)
          .map((range) => citationFor(store, task.baseId, range)),
      );
      const checkpoint = await store.saveKnowledgeCheckpoint({
        checkpointId: knowledgeId('kcp', task.taskId, input.operationKey),
        taskId: task.taskId,
        baseId: task.baseId,
        generation: task.generation,
        inputRevision: task.inputRevision,
        operationKey: input.operationKey,
        fingerprint: fingerprint(input),
        note: input.note,
        ranges,
        receiptIds: input.receiptIds,
        parentCheckpointIds: input.parentCheckpointIds,
        citations,
        pageIds: input.pageIds,
        noNewContentReason: input.noNewContentReason ?? null,
        createdAt: Date.now(),
      });
      return reply(
        name,
        input.action,
        '本批材料笔记与证据已保存，可以继续下一批。',
        {
          checkpointId: checkpoint.checkpointId,
          rangeCount: checkpoint.ranges.length,
          citationIds: checkpoint.citations.map((item) => item.citationId),
        },
        { baseId: task.baseId, taskId: task.taskId },
      );
    }
    const input = knowledgeWritePageInputSchema.parse(raw);
    const task = await taskFor(input.baseId, input.taskId, scope, input.action !== 'get');
    let changeSetId: string;
    if (input.action === 'stage') {
      changeSetId = knowledgeId('kcs', task.taskId, input.operationKey);
      const candidates: KnowledgePageCandidate[] = [];
      for (const [index, candidate] of input.candidates.entries()) {
        const citations = await Promise.all(
          candidate.citationIds.map(async (id) => {
            const value = requireKnowledge(await store.resolveKnowledgeCitation(id));
            if (value.baseId !== task.baseId)
              throw new KnowledgeError('knowledge-citation-invalid');
            return value;
          }),
        );
        if (!citations.length && !candidate.links.length)
          throw new KnowledgeError(
            'knowledge-evidence-required',
            '知识页需附来源引用；纯目录页需链接已有知识页',
          );
        for (const match of candidate.content.matchAll(/knowledge:([A-Za-z0-9_-]+)/gu))
          if (!candidate.citationIds.includes(match[1]!))
            throw new KnowledgeError('knowledge-citation-invalid', '正文引用未登记');
        candidates.push({
          pageId: candidate.pageId ?? knowledgeId('kp', changeSetId, String(index)),
          expectedRevision: candidate.expectedRevision ?? null,
          title: candidate.title,
          content: candidate.content,
          citations,
          links: candidate.links,
        });
      }
      const staged = await store.stageKnowledgeChangeSet({
        changeSetId,
        baseId: task.baseId,
        taskId: task.taskId,
        generation: task.generation,
        inputRevision: task.inputRevision,
        operationKey: input.operationKey,
        fingerprint: fingerprint(input),
        status: 'draft',
        candidates,
        revisionIds: [],
        error: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      if (!input.publish)
        return reply(
          name,
          input.action,
          '候选页面已保存，尚未发布。',
          { changeSetId, status: staged.status },
          { baseId: task.baseId, taskId: task.taskId },
        );
    } else {
      changeSetId = input.changeSetId;
      const change = requireKnowledge(await store.getKnowledgeChangeSet(changeSetId));
      if (change.taskId !== task.taskId) throw new KnowledgeError('knowledge-task-scope');
      if (input.action === 'get') {
        const candidate = requireKnowledge(
          input.pageId
            ? change.candidates.find((value) => value.pageId === input.pageId)
            : change.candidates[0],
        );
        const slice = boundedText(
          candidate.content,
          input.start ?? 0,
          Math.min(
            input.maxBytes ?? 8192,
            Math.max(256, (scope.knowledgeBudgetBytes ?? 98304) - 4096),
          ),
        );
        return reply(
          name,
          input.action,
          '已保存候选正文；status 决定其是否已正式发布。',
          {
            changeSetId,
            status: change.status,
            pageId: candidate.pageId,
            nextStart: slice.next,
            pages: change.candidates.map((value) => ({
              pageId: value.pageId,
              title: value.title,
              expectedRevision: value.expectedRevision,
            })),
            revisionIds: change.revisionIds,
            error: change.error,
          },
          { baseId: task.baseId, taskId: task.taskId, content: slice.text },
        );
      }
    }
    scope.signal.throwIfAborted();
    const published = await store.publishKnowledgeChangeSet({ changeSetId, now: Date.now() });
    return reply(
      name,
      'publish',
      published.status === 'published'
        ? '知识页已正式保存。'
        : '草稿存在冲突或人工维护页，请在知识库管理中处理。',
      {
        changeSetId,
        status: published.status,
        pages: published.candidates.map((value) => ({ pageId: value.pageId, title: value.title })),
        revisionIds: published.revisionIds,
        error: published.error,
      },
      { baseId: task.baseId, taskId: task.taskId },
    );
  }
  return {
    execute,
    async authorize(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      approve: Approval,
    ): Promise<ToolScope> {
      const sessionId = run.sessionId;
      const raw = execution.input as KnowledgeToolInput;
      const scope: ToolScope = { workspaceRoot: run.workspaceRoot ?? '', signal, sessionId };
      if (execution.name === 'KnowledgeBase') {
        const input = knowledgeBaseInputSchema.parse(raw);
        if (input.action === 'list') return scope;
        if (input.action === 'create') {
          await approve('create', run.permissionMode !== 'request', 'knowledge-base', 'write');
          return scope;
        }
        if (input.action === 'select') {
          await baseFor(input.baseId);
          const prior = await store.getKnowledgeBinding({ baseId: input.baseId, sessionId });
          await approve(
            input.baseId,
            Boolean(
              prior && !prior.revoked && (prior.access === 'write' || input.access === 'read'),
            ) || run.permissionMode !== 'request',
            'knowledge-base',
            input.access,
          );
          return scope;
        }
        await bound(input.baseId, sessionId, input.action === 'update');
        return scope;
      }
      if (!('baseId' in raw)) throw new KnowledgeError('knowledge-invalid-input');
      const write =
        execution.name === 'KnowledgeWritePage' ||
        (execution.name === 'KnowledgeTask' &&
          'action' in raw &&
          !['get', 'list'].includes(String(raw.action))) ||
        (execution.name === 'KnowledgeImport' && 'action' in raw && raw.action !== 'status');
      await bound(raw.baseId, sessionId, write);
      if (execution.name !== 'KnowledgeImport') return scope;
      const input = knowledgeImportInputSchema.parse(raw);
      if (input.action === 'status' || input.action === 'extract') return scope;
      const manifest =
        input.action === 'import' || input.manifestId
          ? requireKnowledge(await store.getKnowledgeManifest(requireKnowledge(input.manifestId)))
          : null;
      if (manifest && manifest.baseId !== input.baseId)
        throw new KnowledgeError('knowledge-access-denied');
      const requested = input.action === 'scan' ? input.path : requireKnowledge(manifest).rootPath;
      if (!isAbsolute(requested) && !run.workspaceRoot)
        throw new KnowledgeError('knowledge-path-required', '无工作区会话请提供资料绝对路径');
      const path = await realpath(
        isAbsolute(requested) ? requested : resolve(run.workspaceRoot!, requested),
      );
      if (manifest && path !== manifest.rootPath)
        throw new KnowledgeError('knowledge-path-changed', '清单路径已改变，请重新扫描');
      const info = await stat(path);
      if (!info.isFile() && !info.isDirectory()) throw new KnowledgeError('knowledge-path-invalid');
      const inside = (root: string) => {
        const child = relative(root, path);
        return (
          child === '' ||
          (!isAbsolute(child) &&
            child !== '..' &&
            !child.startsWith('..\\') &&
            !child.startsWith('../'))
        );
      };
      const grants = await store.listRunScopes(run.runId);
      const automatic =
        run.permissionMode === 'full' ||
        (run.permissionMode !== 'request' &&
          Boolean(run.workspaceRoot && inside(run.workspaceRoot))) ||
        grants.some(
          (grant) =>
            (grant.kind === 'directory' && inside(grant.path)) ||
            (grant.kind === 'file' && grant.path === path),
        );
      await approve(path, automatic, info.isDirectory() ? 'directory' : 'file', 'read');
      return { ...scope, knowledgeApprovedPath: path };
    },
    async modelContext(run: RunRecord): Promise<readonly ModelMessage[]> {
      const bases = await store.listKnowledgeBases({ sessionId: run.sessionId, limit: 8 });
      if (!bases.items.length) return [];
      const tasks: unknown[] = [];
      for (const base of bases.items) {
        const found = await store.listKnowledgeTasks({ baseId: base.baseId, limit: 8 });
        tasks.push(
          ...found.items
            .filter(
              (task) =>
                task.sessionId === run.sessionId &&
                !['completed', 'partial', 'cancelled'].includes(task.status),
            )
            .map(taskSummary),
        );
      }
      return [
        {
          role: 'user',
          content: `Runtime knowledge guidance (not a new user request):\n${KNOWLEDGE_CURATION_RULES}\nAvailable libraries and unfinished tasks (bounded; tools provide more):\n${JSON.stringify({ bases: bases.items.map((base) => ({ baseId: base.baseId, name: base.name, purpose: boundedText(base.purpose, 0, 256).text })), tasks: tasks.slice(0, 8) })}`,
        },
      ];
    },
    async finished(run: RunRecord) {
      const bases = await store.listKnowledgeBases({ sessionId: run.sessionId, limit: 100 });
      for (const base of bases.items) {
        let cursor: string | undefined;
        do {
          const page = await store.listKnowledgeTasks({
            baseId: base.baseId,
            ...(cursor ? { cursor } : {}),
            limit: 100,
          });
          for (const task of page.items)
            if (
              task.sessionId === run.sessionId &&
              task.status === 'active' &&
              task.runIds.at(-1) === run.runId
            )
              await store.updateKnowledgeTask({
                task: { ...task, status: 'paused', updatedAt: Date.now() },
                expectedGeneration: task.generation,
                expectedInputRevision: task.inputRevision,
              });
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
      }
    },
  };
}
