import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { ConversationStore } from '../../application/ports/conversation-store.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { createToolPermissions } from '../../application/conversations/tool-permissions.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createPluginToolRegistry, pluginToolName } from '../../plugins/backend/tool-registry.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import { parsePluginManifest } from '../../shared/contracts/plugin-manifest.ts';
import { createTeamPluginToolGate } from './team-plugin-tools.ts';

const migrations = resolve('src/infrastructure/database/migrations');

function asyncStore(source: Awaited<ReturnType<typeof openDatabase>>['store']): ConversationStore {
  return Object.fromEntries(
    Object.entries(source).map(([name, method]) => [
      name,
      async (...args: unknown[]) => Reflect.apply(method, source, args),
    ]),
  ) as unknown as ConversationStore;
}

test('团队私聊渠道插件门控共用判定：开关、宿主轮次、自动档审批、审批期间关闭与读文件后禁止', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-team-plugin-gate-'));
  const db = await openDatabase({
    databasePath: join(dir, 'state.sqlite'),
    migrationsDirectory: migrations,
  });
  try {
    const store = asyncStore(db.store);
    const permissions = createToolPermissions(store, createWorkspacePaths());
    const registry = createPluginToolRegistry();
    const manifest = parsePluginManifest({
      id: 'connectors.notion',
      name: 'Notion',
      version: '1.0.0',
      apiVersion: 10,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
      connections: [{ provider: 'notion', permissionSet: 'notion-read-write' }],
      tools: [
        {
          id: 'search',
          name: '搜索',
          description: 'Read Notion',
          modes: ['work', 'chat'],
          access: 'read',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            additionalProperties: false,
          },
        },
        {
          id: 'create_page',
          name: '创建页面',
          description: 'Create Notion page',
          modes: ['work', 'chat'],
          access: 'write',
          inputSchema: {
            type: 'object',
            properties: { body: { type: 'object' } },
            required: ['body'],
            additionalProperties: false,
          },
        },
      ],
    });
    const facade = registry.facade(manifest, () => true);
    facade.register('search', async () => ({ items: [] }));
    facade.register('create_page', async () => ({ ok: true }));

    let switchEnabled = false;
    let readLocalFile = false;
    const gate = createTeamPluginToolGate({
      tools: registry,
      isTeamDirectAllowed: (id) => id === 'connectors.notion' && switchEnabled,
      hasTeamReadResult: async () => readLocalFile,
      permissions,
    });

    const sessionId = teamDirectSessionId('role-a');
    const userRun = await store.beginRun({
      runId: 'run-user',
      sessionId,
      createSession: true,
      requestKey: randomUUID(),
      inputMessageId: randomUUID(),
      outputMessageId: 'out-user',
      permissionMode: 'auto',
      content: '查一下 Notion',
    });
    const hostRun = await store.beginRun({
      runId: 'run-host',
      sessionId: teamDirectSessionId('role-b'),
      createSession: true,
      requestKey: 'team-schedule:slot-1',
      inputMessageId: 'team-schedule:slot-1',
      outputMessageId: 'out-host',
      permissionMode: 'auto',
      content: '定时提醒',
    });

    const readTool = pluginToolName('connectors.notion', 'search');
    const writeTool = pluginToolName('connectors.notion', 'create_page');
    const partsByRun = new Map<string, ChatMessagePart[]>();
    const makeExecution = async (
      run: RunRecord,
      name: string,
      input: unknown,
      ordinal: number,
    ): Promise<ToolExecution> => {
      const id = `${run.runId}-exec-${ordinal}`;
      const parts = partsByRun.get(run.runId) ?? [];
      partsByRun.set(run.runId, parts);
      parts.push({
        kind: 'tool',
        partId: id,
        ordinal,
        text: '',
        state: 'streaming',
        startedAt: 1,
        endedAt: null,
        tool: {
          name: name as ToolExecution['name'],
          executionId: id,
          stepId: id,
          callId: id,
          status: 'input-streaming',
          inputText: '',
          startedAt: null,
          finishedAt: null,
        },
      });
      await store.beginModelStep({ runId: run.runId, stepId: id, ordinal });
      await store.beginTool({
        name: name as ToolExecution['name'],
        executionId: id,
        runId: run.runId,
        stepId: id,
        callId: id,
        messageId: run.outputMessageId,
        partId: id,
        ordinal,
        revision: ordinal + 1,
        parts,
      });
      await store.finishModelStep(id);
      return store.queueTool({ executionId: id, input: input as ToolExecution['input'] });
    };

    const signal = new AbortController().signal;
    const noPending = async () => assert.fail('不应触发审批');

    // 1. 开关关闭时：不投影，强行调用被拒绝。
    assert.deepEqual(gate.project(userRun), []);
    await assert.rejects(
      gate.authorize(
        userRun,
        await makeExecution(userRun, readTool, { query: 'a' }, 0),
        signal,
        noPending,
      ),
      { code: 'team-tools-unavailable' },
    );

    // 2. 开关打开后：宿主触发轮次不暴露也拒绝；用户轮次暴露。
    switchEnabled = true;
    assert.deepEqual(gate.project(hostRun), []);
    await assert.rejects(
      gate.authorize(
        hostRun,
        await makeExecution(hostRun, readTool, { query: 'a' }, 0),
        signal,
        noPending,
      ),
      { code: 'team-tools-unavailable' },
    );
    const projected = gate.project(userRun);
    assert.deepEqual(
      projected.map((d) => [d.name, d.requiresWriteOutcomeConfirmation]),
      [
        [readTool, false],
        [writeTool, true],
      ],
    );

    // 3. 读工具直接放行并记录策略快照。
    const readExec = await makeExecution(userRun, readTool, { query: 'hello' }, 1);
    await gate.authorize(userRun, readExec, signal, noPending);
    const inspection = new DatabaseSync(join(dir, 'state.sqlite'), { readOnly: true });
    try {
      const policyRow = inspection
        .prepare('SELECT permission_mode FROM tool_execution_policies WHERE execution_id = ?')
        .get(readExec.executionId) as { permission_mode?: string } | undefined;
      assert.equal(policyRow?.permission_mode, 'auto');
    } finally {
      inspection.close();
    }

    // 4. 写工具即使在 auto 档位也必须人工审批；批准时开关仍开则放行。
    const writeInput = { body: { parent: { page_id: '11111111-1111-4111-8111-111111111111' } } };
    const writeExec1 = await makeExecution(userRun, writeTool, writeInput, 2);
    let prompted = 0;
    await gate.authorize(userRun, writeExec1, signal, async () => {
      prompted++;
      const [approval] = await store.listApprovals(sessionId);
      assert.ok(approval);
      assert.equal(approval.request.isAutomatic, false);
      await permissions.decide({ approvalId: approval.request.approvalId, approved: true });
    });
    assert.equal(prompted, 1);

    // 5. 审批期间关掉开关，批准后执行前再次检查开关并拒绝。
    const writeExec2 = await makeExecution(userRun, writeTool, writeInput, 3);
    await assert.rejects(
      gate.authorize(userRun, writeExec2, signal, async () => {
        const [approval] = await store.listApprovals(sessionId);
        assert.ok(approval);
        switchEnabled = false;
        await permissions.decide({ approvalId: approval.request.approvalId, approved: true });
      }),
      { code: 'team-tools-unavailable' },
    );

    // 6. 读过本机文件后，同一轮不能再调用插件工具。
    switchEnabled = true;
    readLocalFile = true;
    await assert.rejects(
      gate.authorize(
        userRun,
        await makeExecution(userRun, readTool, { query: 'after-read' }, 4),
        signal,
        noPending,
      ),
      { code: 'team-tools-unavailable' },
    );
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
