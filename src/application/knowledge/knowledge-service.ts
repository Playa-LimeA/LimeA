import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { ModelMessage } from 'ai';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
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
import { boundedText, requireKnowledge } from './knowledge-helpers.ts';
import { executeBase, searchKnowledge } from './knowledge-library-actions.ts';
import { executeImport } from './knowledge-import-action.ts';
import { readKnowledge } from './knowledge-read.ts';
import { createKnowledgeAccess } from './knowledge-access.ts';
import { executePage } from './knowledge-page-actions.ts';
import { executeTask } from './knowledge-task-actions.ts';
import { taskSummary } from './knowledge-result.ts';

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
  const access = createKnowledgeAccess(store);
  const { baseFor, bound, taskFor } = access;
  async function execute(
    name: KnowledgeToolName,
    raw: KnowledgeToolInput,
    scope: ToolScope,
  ): Promise<KnowledgeToolResult> {
    scope.signal.throwIfAborted();
    const sessionId = requireKnowledge(scope.sessionId);
    switch (name) {
      case 'KnowledgeBase':
        return executeBase(store, access, knowledgeBaseInputSchema.parse(raw), sessionId);
      case 'KnowledgeRead':
        return readKnowledge(store, access, knowledgeReadInputSchema.parse(raw), scope);
      case 'KnowledgeSearch':
        return searchKnowledge(store, bound, knowledgeSearchInputSchema.parse(raw), sessionId);
      case 'KnowledgeImport':
        return executeImport(
          store,
          importer,
          access,
          knowledgeImportInputSchema.parse(raw),
          sessionId,
          scope,
        );
      case 'KnowledgeTask':
        return executeTask(store, access, knowledgeTaskInputSchema.parse(raw), sessionId, scope);
      case 'KnowledgeWritePage':
        return executePage(store, taskFor, knowledgeWritePageInputSchema.parse(raw), scope);
    }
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
