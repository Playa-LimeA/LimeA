import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { createKnowledgeSources } from '../../infrastructure/knowledge/knowledge-sources.ts';
import test from 'node:test';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import { createKnowledgeService } from './knowledge-service.ts';
import { createKnowledgeTools } from '../../harness/tools/builtin/knowledge.ts';
import { createKnowledgeImporter } from './knowledge-import.ts';
import {
  knowledgeBaseInputSchema,
  KnowledgeError,
} from '../../shared/contracts/tools/knowledge.ts';

test('知识权限在每次调用前捕获当前档位，运行由full降至request后需要批准', async () => {
  let reads = 0;
  let captures = 0;
  let approval: ToolApproval | undefined;
  let automatic: boolean | undefined;
  const store = {
    async getSession() {
      reads++;
      return { workspaceBoundAt: 1, permissionMode: 'request' };
    },
    async captureToolPolicy(input: { permissionMode: string }) {
      captures++;
      return { permissionMode: input.permissionMode };
    },
    async createApproval(input: {
      approvalId: string;
      automatic: boolean;
      path: string;
      inputJson: string;
    }) {
      automatic = input.automatic;
      approval = {
        request: {
          type: 'tool-approval-request',
          approvalId: input.approvalId,
          toolCallId: 'call',
        },
        response: null,
        sessionId: 'session',
        runId: 'run',
        executionId: 'execution',
        path: input.path,
        inputJson: input.inputJson,
        status: 'approved',
        createdAt: Date.now(),
      };
      return approval;
    },
    async getApproval() {
      return approval;
    },
  } as unknown as ConversationStore & Parameters<typeof createKnowledgeService>[0]['store'];
  const knowledge = createKnowledgeService({
    store,
    importer: createKnowledgeImporter({ store, sources: createKnowledgeSources() }),
  });
  const permissions = createToolPermissions(
    store,
    createWorkspacePaths(),
    undefined,
    undefined,
    undefined,
    undefined,
    knowledge,
  );
  await permissions.authorize(
    { runId: 'run', sessionId: 'session', permissionMode: 'full' } as RunRecord,
    {
      executionId: 'execution',
      name: 'KnowledgeBase',
      input: knowledgeBaseInputSchema.parse({ action: 'create', operationKey: 'key', name: '库' }),
    } as ToolExecution,
    new AbortController().signal,
    async () => {},
  );
  assert.equal(reads, 1);
  assert.equal(captures, 1);
  assert.equal(automatic, false);
});

test('知识读取预算不足时不执行服务，临界结果不再扩张当前工作集', async () => {
  let executed = 0;
  const tools = createKnowledgeTools({
    async execute() {
      executed++;
      return {
        type: 'knowledge',
        tool: 'KnowledgeRead',
        action: 'source',
        summary: 'body',
        content: 'x'.repeat(12000),
      };
    },
  });
  const read = tools.find((tool) => tool.name === 'KnowledgeRead')!;
  const input = { target: 'source', baseId: 'base', versionId: 'version' };
  const scope = {
    workspaceRoot: '',
    signal: new AbortController().signal,
    knowledgeBudgetBytes: 4096,
  };
  await assert.rejects(
    read.execute(input, scope),
    (error) => error instanceof KnowledgeError && error.code === 'knowledge-context-budget',
  );
  assert.equal(executed, 0);
  await assert.rejects(
    read.execute(input, { ...scope, knowledgeBudgetBytes: 12000 }),
    (error) => error instanceof KnowledgeError && error.code === 'knowledge-result-budget',
  );
  assert.equal(executed, 1);
});
