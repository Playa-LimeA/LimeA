import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './open-database.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrations = join(project, 'src/infrastructure/database/migrations');

async function temporary(action: (databasePath: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'limea-todos-'));
  try {
    await action(join(directory, 'limea.sqlite'));
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test('待办：整表替换、清空、会话隔离与上限兜底', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = database;
      store.createSession({ sessionId: 's1', title: '会话一' });
      store.createSession({ sessionId: 's2', title: '会话二' });

      const first = store.replaceSessionTodos({
        sessionId: 's1',
        items: [
          { content: '看代码', state: 'done' },
          { content: '写实现', state: 'active' },
        ],
      });
      assert.deepEqual(
        first.map((item) => item.id),
        ['t1', 't2'],
      );

      // 整表替换：上一份的两条全部消失，只剩这次的一条。
      store.replaceSessionTodos({
        sessionId: 's1',
        items: [{ content: '只留这条', state: 'pending' }],
      });
      assert.deepEqual(store.listSessionTodos('s1'), [
        { id: 't1', content: '只留这条', state: 'pending' },
      ]);
      // 会话隔离：另一个会话不受影响。
      assert.deepEqual(store.listSessionTodos('s2'), []);

      // 空数组表示清空。
      store.replaceSessionTodos({ sessionId: 's1', items: [] });
      assert.deepEqual(store.listSessionTodos('s1'), []);

      // 工具层已经限 100 条，这里验证仓储自己也收口（防别的调用方绕过工具）。
      const many = Array.from({ length: 120 }, (_, index) => ({
        content: `任务 ${index}`,
        state: 'pending' as const,
      }));
      const capped = store.replaceSessionTodos({ sessionId: 's2', items: many });
      assert.equal(capped.length, 100);
      assert.equal(capped[99]?.id, 't100');
    } finally {
      database.close();
    }
  });
});

test('0028 升到 0029：重建 tool_executions 时旧数据全部保留，并允许写入 Todo 执行', async () => {
  await temporary(async (databasePath) => {
    // 1. 造一个只到 0028 的迁移目录（与 skills-migration 测试同一套截断做法）。
    const fixture = join(dirname(databasePath), 'migrations-0028');
    await cp(migrations, fixture, { recursive: true });
    const manifest = JSON.parse(await readFile(join(fixture, 'manifest.json'), 'utf8')) as {
      id: string;
    }[];
    await writeFile(
      join(fixture, 'manifest.json'),
      JSON.stringify(manifest.filter((entry) => entry.id <= '0028_file_change_checkpoints')),
    );

    // 2. 在 0028 上留下旧数据：会话、一轮运行、一个 Read 执行（含消息分片）、
    //    一条 Ask 问题、一条文件改动快照和一条撤销明细——正好覆盖重 Build 的每个子表。
    const legacy = await openDatabase({ databasePath, migrationsDirectory: fixture });
    try {
      const { store } = legacy;
      store.createSession({ sessionId: 's1', title: '旧会话' });
      store.beginRun({
        sessionId: 's1',
        runId: 'run-1',
        requestKey: 'request-1',
        inputMessageId: 'user-1',
        outputMessageId: 'assistant-1',
        content: '旧输入',
        modelRef: 'test/model',
      });
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      const input = JSON.stringify({ file_path: 'notes.txt' });
      await store.beginTool({
        name: 'Read',
        executionId: 'execution-1',
        runId: 'run-1',
        stepId: 'step-1',
        callId: 'call-1',
        messageId: 'assistant-1',
        partId: 'tool-1',
        ordinal: 0,
        revision: 1,
        parts: [
          {
            partId: 'tool-1',
            kind: 'tool',
            ordinal: 0,
            text: input,
            state: 'complete',
            startedAt: 10,
            endedAt: 11,
            tool: {
              executionId: 'execution-1',
              stepId: 'step-1',
              callId: 'call-1',
              name: 'Read',
              status: 'input-streaming',
              inputText: input,
              startedAt: null,
              finishedAt: null,
            },
          },
        ],
      });
    } finally {
      legacy.close();
    }

    // 3. 用裸连接补子表数据。外键默认关闭，但字段都取自真实存在的行，升级后仍能通过校验。
    const seed = new DatabaseSync(databasePath);
    try {
      seed.exec(`
        INSERT INTO tool_questions (question_id, execution_id, run_id, session_id, questions_json, timeout_ms, deadline_at, status, answers_json, created_at, decided_at)
          VALUES ('q1', 'execution-1', 'run-1', 's1', '{"questions":[]}', NULL, NULL, 'pending', NULL, 20, NULL);
        INSERT INTO file_change_snapshots (change_id, session_id, run_id, message_id, execution_id, workspace_root, path, absolute_path, existed_before, before_sha, after_sha, before_blob, after_blob, write_added, write_deleted, state, created_at, committed_at)
          SELECT 'c1', session_id, run_id, message_id, 'execution-1', 'E:/repo', 'a.txt', 'E:/repo/a.txt', 0, NULL, 'sha-after', NULL, NULL, 1, 0, 'committed', 21, 21
          FROM messages WHERE message_id = 'user-1';
        INSERT INTO file_change_rewinds (rewind_id, session_id, run_id, status, reason, plan_json, created_at, finished_at)
          VALUES ('r1', 's1', 'run-1', 'pending', NULL, '{"items":[]}', 22, NULL);
        INSERT INTO file_change_rewind_items (rewind_id, session_id, change_id, action, expected_sha, journal_sha, journal_blob, result)
          VALUES ('r1', 's1', 'c1', 'restore', NULL, NULL, NULL, 'pending');
        INSERT INTO tool_approvals (approval_id, execution_id, path, kind, access_mode, input_json, status, automatic, created_at, decided_at)
          VALUES ('a1', 'execution-1', 'E:/repo/a.txt', 'file', 'write', '{"file_path":"a.txt"}', 'approved', 1, 23, 23);
        INSERT INTO tool_execution_policies (execution_id, permission_mode, shell_snapshot, captured_at)
          VALUES ('execution-1', 'request', NULL, 24);
        INSERT INTO image_context_omissions (execution_id, session_id, omitted_by_run_id, reason, created_at)
          VALUES ('execution-1', 's1', 'run-1', 'request-budget', 25);
        INSERT INTO command_executions (execution_id, session_id, origin_run_id, job_id, status, cleanup_state, revision, finished_at, notification, delivery_run_id, logs_cleared_at, payload)
          VALUES ('execution-1', 's1', 'run-1', NULL, 'exited', 'verified', 1, 26, 'none', NULL, NULL,
            '{"executionId":"execution-1","sessionId":"s1","originRunId":"run-1","status":"exited","jobId":null,"revision":1,"cleanupState":"verified"}');
      `);
    } finally {
      seed.close();
    }

    // 4. 换成完整迁移目录重开：0029 会重建 tool_executions 并加 session_todos。
    const upgraded = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = upgraded;
      // 旧执行与消息分片还在
      assert.equal(store.getRun('run-1')?.runId, 'run-1');
      // listQuestions 只返回 running 会话的 pending 问题，这里用按 id 读，避免被过滤条件干扰。
      assert.equal(store.getQuestion('q1')?.sessionId, 's1');
      // 用 getFileChange 而不是 listFileChangeRunIntents：后者只看 intent 状态。
      assert.equal(store.getFileChange('c1')?.path, 'a.txt');
      assert.ok(store.getFileChangeRewind({ rewindId: 'r1' }));

      // 新工具名可以写入。旧运行在重开库时已被标记为中断，这里单开一轮。
      store.beginRun({
        sessionId: 's1',
        runId: 'run-2',
        requestKey: 'request-2',
        inputMessageId: 'user-2',
        outputMessageId: 'assistant-2',
        content: '升级后的输入',
        modelRef: 'test/model',
      });
      await store.beginModelStep({ runId: 'run-2', stepId: 'step-2', ordinal: 0 });
      await store.beginTool({
        name: 'Todo',
        executionId: 'execution-2',
        runId: 'run-2',
        stepId: 'step-2',
        callId: 'call-2',
        messageId: 'assistant-2',
        partId: 'tool-2',
        ordinal: 0,
        revision: 1,
        parts: [
          {
            partId: 'tool-2',
            kind: 'tool',
            ordinal: 0,
            text: '{"items":[]}',
            state: 'complete',
            startedAt: 30,
            endedAt: 31,
            tool: {
              executionId: 'execution-2',
              stepId: 'step-2',
              callId: 'call-2',
              name: 'Todo',
              status: 'input-streaming',
              inputText: '{"items":[]}',
              startedAt: null,
              finishedAt: null,
            },
          },
        ],
      });

      // 待办表在升级后可读写
      const items = store.replaceSessionTodos({
        sessionId: 's1',
        items: [{ content: '升级后的第一条', state: 'active' }],
      });
      assert.deepEqual(items, [{ id: 't1', content: '升级后的第一条', state: 'active' }]);
    } finally {
      upgraded.close();
    }

    // 5. 重建过的表都要有真实数据回灌，且整库没有外键悬挂。
    const check = new DatabaseSync(databasePath);
    try {
      const tables = [
        'tool_executions',
        'message_parts',
        'tool_approvals',
        'command_executions',
        'tool_execution_policies',
        'image_context_omissions',
        'tool_questions',
        'file_change_snapshots',
        'file_change_rewind_items',
      ];
      for (const table of tables) {
        const row = check.prepare(`SELECT count(*) AS n FROM ${table}`).get();
        assert.ok(Number(row?.['n']) >= 1, `${table} 升级后没有数据`);
      }
      // 9 张重建表的引用关系整体自洽
      assert.deepEqual(check.prepare('PRAGMA foreign_key_check').all(), []);
      // 触发器跟着重建：策略行不可改
      assert.throws(
        () => check.exec("UPDATE tool_execution_policies SET permission_mode = 'full'"),
        /tool-execution-policy-immutable/,
      );
      // 唯一约束跟着重建：同 (execution, path, access_mode) 不能再插
      assert.throws(
        () =>
          check.exec(
            "INSERT INTO tool_approvals (approval_id, execution_id, path, kind, access_mode, input_json, status, automatic, created_at, decided_at) VALUES ('a2','execution-1','E:/repo/a.txt','file','write','{}','pending',0,27,NULL)",
          ),
        /UNIQUE constraint failed/,
      );
    } finally {
      check.close();
    }
  });
});
