import assert from 'node:assert/strict';
import test from 'node:test';
import type { Automation } from '../../../shared/contracts/automations.ts';
import type { AutomationCreateInput } from '../../../shared/contracts/automations.ts';
import { createAutomationTool } from './automation-tool.ts';

function fakeServices() {
  const created: AutomationCreateInput[] = [];
  const deleted: string[] = [];
  const store: Automation[] = [];
  const asAutomation = (input: AutomationCreateInput, index: number): Automation => ({
    automationId: `automation-${index}`,
    title: input.title,
    prompt: input.prompt,
    cronExpr: input.cronExpr ?? '*/10 * * * *',
    ...(input.scheduleRule ? { scheduleRule: input.scheduleRule } : {}),
    workspaceId: input.workspaceId ?? null,
    permissionMode: input.permissionMode ?? 'auto',
    origin: input.origin ?? 'page',
    recurring: input.recurring ?? true,
    runCount: 0,
    lifecycleStatus: 'active',
    nextRunAt: Date.now() + 600_000,
    dispatchStatus: 'idle',
    dispatchAttempts: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return {
    created,
    deleted,
    store,
    services: {
      async get(automationId: string) {
        const found = store.find((item) => item.automationId === automationId);
        if (!found) throw new Error('任务不存在');
        return found;
      },
      async create(input: AutomationCreateInput) {
        created.push(input);
        const automation = asAutomation(input, store.length);
        store.push(automation);
        return automation;
      },
      async list() {
        return [...store];
      },
      async delete(automationId: string) {
        deleted.push(automationId);
        const index = store.findIndex((item) => item.automationId === automationId);
        if (index >= 0) store.splice(index, 1);
      },
    },
  };
}

const scope = { workspaceRoot: 'E:/repo', signal: new AbortController().signal, sessionId: 's1' };

test('定时任务工具：创建绑定会话工作区与权限', async () => {
  const { created, services } = fakeServices();
  const tool = createAutomationTool({
    automations: services,
    resolveSession: async () => ({ workspaceId: 'ws-1', permissionMode: 'full' }),
  });
  const result = await tool.execute(
    {
      action: 'create',
      title: '喝水提醒',
      prompt: '提醒我喝水',
      intervalUnit: 'minute',
      interval: 20,
    },
    scope,
  );
  assert.equal(result.type, 'automation');
  assert.equal(result.action, 'create');
  assert.equal(result.automation?.title, '喝水提醒');
  assert.equal(created[0]?.origin, 'chat');
  assert.equal(created[0]?.workspaceId, 'ws-1');
  assert.equal(created[0]?.permissionMode, 'full');
});

test('定时任务工具：列出与删除', async () => {
  const { store, deleted, services } = fakeServices();
  const tool = createAutomationTool({
    automations: services,
    resolveSession: async () => null,
  });
  await tool.execute(
    { action: 'create', title: '日报', prompt: '写日报', cronExpr: '0 18 * * *' },
    scope,
  );
  const list = await tool.execute({ action: 'list' }, scope);
  assert.equal(list.automations?.length, 1);
  const target = store[0]!;
  const removed = await tool.execute(
    { action: 'delete', automationId: target.automationId },
    scope,
  );
  assert.equal(removed.action, 'delete');
  assert.equal(removed.automation?.title, '日报');
  assert.deepEqual(deleted, [target.automationId]);
  assert.equal((await tool.execute({ action: 'list' }, scope)).automations?.length, 0);
});

test('定时任务工具：创建缺少调度或标题被输入校验拒绝', async () => {
  const { services } = fakeServices();
  const tool = createAutomationTool({
    automations: services,
    resolveSession: async () => null,
  });
  await assert.rejects(
    tool.execute({ action: 'create', title: '缺调度', prompt: '占位' } as never, scope),
    /cronExpr|intervalUnit|relativeDelayMinutes|create requires/,
  );
  await assert.rejects(
    tool.execute({ action: 'create', prompt: '缺标题', cronExpr: '0 9 * * *' } as never, scope),
    /title/,
  );
  await assert.rejects(tool.execute({ action: 'delete' } as never, scope), /automationId/);
});
