import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { loadMigrations, migrateDatabase } from '../../src/infrastructure/database/migrations.ts';
import { createRepositories } from '../../src/infrastructure/database/repositories.ts';
import {
  mcpApprovalTarget,
  mcpDefinitionSchema,
  type McpSnapshot,
  type McpResult,
} from '../../src/shared/contracts/mcp.ts';
import type { DatabaseMethods } from '../../src/infrastructure/database/protocol.ts';

export async function mcpFixture(path = ':memory:') {
  const db = new DatabaseSync(path);
  await migrateDatabase(
    db,
    loadMigrations(resolve('src/infrastructure/database/migrations')),
    () => {},
    async () => {},
  );
  const store = createRepositories(db);
  const asyncStore = new Proxy(store, {
    get(target, property) {
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? async (...args: unknown[]) => value(...args) : value;
    },
  }) as unknown as DatabaseMethods;
  const tool = mcpDefinitionSchema.parse({
    name: 'write',
    modelName: `mcp_${'a'.repeat(48)}`,
    hash: 'a'.repeat(64),
    description: 'Fixture',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  });
  const serverId = randomUUID();
  const server = {
    serverId,
    name: 'Fixture',
    url: 'https://example.com/mcp',
    revision: 1,
    credentialVersion: 1,
    catalogRevision: 1,
    generation: 'generation',
    encryptedHeaders: null,
    removed: false,
    timeoutMs: 1000,
    tools: [tool],
  };
  store.saveMcpServer({ server, expectedRevision: 0 });
  store.registerWorkspace({
    workspaceId: 'w',
    root: 'E:\\fixture',
    kind: 'project',
    selected: true,
  });
  store.saveMcpBinding({
    serverRevision: 1,
    serverId,
    workspaceId: 'w',
    revision: 0,
    enabled: true,
    tools: [{ name: tool.name, hash: tool.hash, readOnly: false }],
  });
  const snapshot: McpSnapshot = {
    serverId,
    serverName: server.name,
    url: server.url,
    configRevision: 1,
    credentialVersion: 1,
    catalogRevision: 1,
    generation: 'generation',
    workspaceId: 'w',
    bindingRevision: 1,
    toolName: tool.name,
    modelName: tool.modelName,
    definitionHash: tool.hash,
    readOnly: false,
  };
  const result: McpResult = {
    type: 'mcp',
    version: 1,
    serverId,
    serverName: server.name,
    toolName: tool.name,
    definitionHash: tool.hash,
    text: ['done'],
    omitted: [],
    truncated: false,
  };
  function run(
    id = 'r',
    mode: 'work' | 'chat' | 'learn' = 'work',
    permissionMode: 'request' | 'auto' | 'full' = 'request',
  ) {
    store.createSession({ sessionId: 's' + id, title: id, conversationMode: mode });
    return store.beginRun({
      sessionId: 's' + id,
      runId: id,
      conversationMode: mode,
      requestKey: id,
      inputMessageId: 'i' + id,
      outputMessageId: 'o' + id,
      content: 'test',
      workspaceId: 'w',
      workspaceRoot: 'E:\\fixture',
      permissionMode,
    });
  }
  let ordinal = 0;
  function execution(runId: string, status = 'running', snap = snapshot, automatic = false) {
    const executionId = 'e' + ++ordinal,
      stepId = 'step' + ordinal,
      run = store.getRun(runId)!;
    db.prepare(
      "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at,finished_at) VALUES(?,?,?,'complete',0,0)",
    ).run(stepId, runId, ordinal);
    db.prepare(
      'INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES(?,?,?,?,?,?,?,?,?,?,0,0)',
    ).run(
      executionId,
      runId,
      stepId,
      'c' + ordinal,
      run.outputMessageId,
      'p' + ordinal,
      ordinal,
      tool.modelName,
      status,
      JSON.stringify({ text: 'hello' }),
    );
    if (status === 'running') {
      store.captureToolPolicy({ executionId, permissionMode: run.permissionMode ?? 'request' });
      const approval = store.createApproval({
        approvalId: 'a' + ordinal,
        executionId,
        path: mcpApprovalTarget(snap),
        inputJson: JSON.stringify({ text: 'hello' }),
        kind: 'mcp-tool',
        accessMode: snap.readOnly ? 'read' : 'write',
        automatic,
      });
      if (!automatic)
        store.decideApproval({ approvalId: approval.request.approvalId, approved: true });
    }
    return store.getToolExecution(executionId)!;
  }
  return { db, store, asyncStore, tool, server, snapshot, result, run, execution };
}
