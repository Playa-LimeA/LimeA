import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { SubagentStore } from '../../application/ports/subagent-store.ts';
import {
  agentTaskSchema,
  subagentSettingsSchema,
  DEFAULT_SUBAGENT_SETTINGS,
  agentSettingsChangeSchema,
  isBuiltinAgentPreset,
  MAX_CUSTOM_AGENT_PRESETS,
  type SubagentSettings,
  type AgentTask,
  type AgentEvent,
  type AgentUsage,
} from '../../shared/contracts/subagents.ts';
import { fail } from './errors.ts';

type SyncStore = {
  [K in keyof SubagentStore]: (
    ...args: Parameters<SubagentStore[K]>
  ) => Awaited<ReturnType<SubagentStore[K]>>;
};
const TASK = `task_id taskId,agent_id agentId,root_session_id rootSessionId,child_session_id childSessionId,parent_run_id parentRunId,child_run_id childRunId,execution_id executionId,title,task,preset_json preset,model_id modelId,status,stop_requested stopRequested,created_at createdAt,finished_at finishedAt,result,error_code errorCode`;
const EVENT = `event_id eventId,run_id runId,task_id taskId,kind,text,delivered_step deliveredStep,before_part_ordinal beforePartOrdinal,acknowledged`;
export function createSubagentRepositories(
  db: DatabaseSync,
  transaction: <T>(fn: () => T) => T,
): SyncStore {
  const task = (row: unknown): AgentTask | null => {
    if (!row) return null;
    const r = row as Record<string, unknown>;
    return agentTaskSchema.parse({
      ...r,
      phase:
        r.status !== 'running'
          ? r.status
          : r.stopRequested
            ? 'stopping'
            : db
                  .prepare(
                    "SELECT 1 FROM tool_approvals a JOIN tool_executions t ON a.execution_id=t.execution_id WHERE t.run_id=? AND a.status='pending'",
                  )
                  .get(String(r.childRunId))
              ? 'waitingApproval'
              : db
                    .prepare('SELECT 1 FROM subagent_write_waits WHERE run_id=? AND waiting=1')
                    .get(String(r.childRunId))
                ? 'waitingWrite'
                : 'running',
      preset: JSON.parse(String(r.preset)),
      stopRequested: Boolean(r.stopRequested),
    });
  };
  const get = (taskId: string) =>
    task(db.prepare(`SELECT ${TASK} FROM subagent_tasks WHERE task_id=?`).get(taskId));
  const required = (taskId: string) => get(taskId) ?? fail('subagent-missing', '子任务不存在');
  const event = (row: unknown): AgentEvent => {
    const r = row as AgentEvent;
    return { ...r, acknowledged: Boolean(r.acknowledged) };
  };
  const resultEvent = (t: AgentTask) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO subagent_events(run_id,task_id,kind,text,request_key) VALUES(?,?,'result',?,?)`,
      )
      .run(
        t.parentRunId,
        t.taskId,
        JSON.stringify({
          taskId: t.taskId,
          agentId: t.agentId,
          title: t.title,
          status: t.status,
          result: t.result,
          errorCode: t.errorCode,
        }),
        `result:${t.taskId}`,
      );
  const noticeParent = (t: AgentTask, text: string, key: string) => {
    db.prepare(
      "INSERT OR IGNORE INTO subagent_events(run_id,kind,text,request_key) VALUES(?,'steer',?,?)",
    ).run(
      t.parentRunId,
      `用户通过任务详情向子代理 ${t.title} 追加了要求：\n${text}`,
      `notice:${key}`,
    );
  };
  const getSettings = () => {
    const row = db.prepare('SELECT settings_json FROM subagent_settings WHERE id=1').get();
    return row
      ? subagentSettingsSchema.parse(JSON.parse(String(row.settings_json)))
      : structuredClone(DEFAULT_SUBAGENT_SETTINGS);
  };
  const saveSettings = (input: SubagentSettings) => {
    const settings = subagentSettingsSchema.parse(input);
    db.prepare(
      'INSERT INTO subagent_settings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET settings_json=excluded.settings_json',
    ).run(JSON.stringify(settings));
    return settings;
  };
  return {
    getSubagentSettings: getSettings,
    changeSubagentSettings(raw) {
      const change = agentSettingsChangeSchema.parse(raw);
      return transaction(() => {
        const settings = getSettings();
        if (change.action === 'configure')
          return saveSettings({
            ...settings,
            enabled: change.settings.enabled ?? settings.enabled,
            concurrency: change.settings.concurrency ?? settings.concurrency,
          });
        if (change.action === 'delete-preset') {
          if (isBuiltinAgentPreset(change.presetId))
            fail('subagent-preset-builtin', '内置预设不能删除');
          // Deletion is idempotent. Durable task snapshots are deliberately untouched.
          return saveSettings({
            ...settings,
            presets: settings.presets.filter((p) => p.id !== change.presetId),
          });
        }
        if (
          change.action === 'update-preset' &&
          !settings.presets.some((p) => p.id === change.presetId)
        ) {
          fail('subagent-preset-missing', '子代理预设不存在或已删除，请重新打开设置核对');
        }
        if (
          settings.presets.some(
            (p) =>
              (change.action !== 'update-preset' || p.id !== change.presetId) &&
              p.name.toLocaleLowerCase() === change.preset.name.toLocaleLowerCase(),
          )
        ) {
          fail('subagent-preset-name-conflict', '子代理名称已存在');
        }
        if (change.action === 'create-preset') {
          if (settings.presets.length >= 3 + MAX_CUSTOM_AGENT_PRESETS)
            fail('subagent-preset-limit', '自定义子代理数量已达上限');
          return saveSettings({
            ...settings,
            presets: [...settings.presets, { ...change.preset, id: `custom_${randomUUID()}` }],
          });
        }
        return saveSettings({
          ...settings,
          presets: settings.presets.map((p) =>
            p.id === change.presetId ? { ...change.preset, id: p.id } : p,
          ),
        });
      });
    },
    createAgentTask(input) {
      const t = agentTaskSchema.parse(input);
      return transaction(() => {
        const existing = task(
          db.prepare(`SELECT ${TASK} FROM subagent_tasks WHERE execution_id=?`).get(t.executionId),
        );
        if (existing) {
          if (
            existing.parentRunId !== t.parentRunId ||
            existing.task !== t.task ||
            existing.title !== t.title ||
            JSON.stringify(existing.preset) !== JSON.stringify(t.preset)
          )
            fail('subagent-request-conflict', `参数不一致，原任务：${existing.taskId}`);
          return existing;
        }
        const settings = getSettings();
        if (!settings.enabled) fail('subagent-disabled', '子代理已停用');
        if (!settings.presets.some((p) => p.id === t.preset.id))
          fail('subagent-preset-missing', '子代理预设不存在或已删除');
        const parent = db
          .prepare(`SELECT session_id, status, conversation_mode FROM runs WHERE run_id=?`)
          .get(t.parentRunId);
        if (db.prepare('SELECT 1 FROM subagent_inbox_closed WHERE run_id=?').get(t.parentRunId))
          fail('subagent-parent-closing', '父运行正在结束');
        if (
          !parent ||
          parent.status !== 'running' ||
          parent.session_id !== t.rootSessionId ||
          parent.conversation_mode !== 'work'
        )
          fail('subagent-parent-inactive', '父运行不可委派');
        if (
          db
            .prepare('SELECT 1 FROM subagent_sessions WHERE child_session_id=?')
            .get(t.rootSessionId) ||
          db
            .prepare(
              "SELECT 1 FROM run_origins WHERE run_id=? AND origin IN ('automation','subagent')",
            )
            .get(t.parentRunId)
        )
          fail('subagent-not-allowed', '当前运行不允许委派');
        // A concurrent SendAgent may already have admitted the next run for this identity.
        // Return a domain conflict so the caller can route its instruction to that inbox.
        if (
          db
            .prepare(
              "SELECT 1 FROM subagent_tasks WHERE agent_id=? AND status IN ('queued','running')",
            )
            .get(t.agentId)
        )
          fail('subagent-already-active', '子代理已有后续任务，请追加到当前任务');
        const count = db
          .prepare("SELECT count(*) n FROM subagent_tasks WHERE status IN ('queued','running')")
          .get()!;
        if (Number(count.n) >= 64) fail('subagent-queue-full', '子任务队列已满');
        const identity = db
          .prepare('SELECT * FROM subagent_sessions WHERE agent_id=?')
          .get(t.agentId);
        if (identity) {
          if (
            identity.root_session_id !== t.rootSessionId ||
            identity.child_session_id !== t.childSessionId
          )
            fail('subagent-scope', '子代理归属不匹配');
        } else {
          db.prepare(
            "INSERT INTO sessions(session_id,title,created_at,updated_at,conversation_mode) VALUES(?,?,?,?,'work')",
          ).run(t.childSessionId, t.title, t.createdAt, t.createdAt);
          db.prepare('INSERT INTO subagent_sessions VALUES(?,?,?)').run(
            t.childSessionId,
            t.rootSessionId,
            t.agentId,
          );
        }
        db.prepare(
          `INSERT INTO subagent_tasks(task_id,agent_id,root_session_id,child_session_id,parent_run_id,execution_id,title,task,preset_json,model_id,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'queued',?)`,
        ).run(
          t.taskId,
          t.agentId,
          t.rootSessionId,
          t.childSessionId,
          t.parentRunId,
          t.executionId,
          t.title,
          t.task,
          JSON.stringify(t.preset),
          t.modelId,
          t.createdAt,
        );
        if (input.notifyParent) noticeParent(t, t.task, t.executionId);
        return required(t.taskId);
      });
    },
    listAgentTasks(input) {
      const filters = ['1=1'];
      const args: string[] = [];
      if (input.rootSessionId) {
        filters.push('root_session_id=?');
        args.push(input.rootSessionId);
      }
      if (input.parentRunId) {
        filters.push('parent_run_id=?');
        args.push(input.parentRunId);
      }
      if (input.agentId) {
        filters.push('agent_id=?');
        args.push(input.agentId);
      }
      if (input.active) filters.push("status IN ('queued','running')");
      return db
        .prepare(
          `SELECT ${TASK} FROM subagent_tasks WHERE ${filters.join(' AND ')} ORDER BY (status IN ('queued','running')) DESC,created_at DESC,task_id DESC LIMIT 200`,
        )
        .all(...args)
        .map((r) => task(r)!);
    },
    getAgentTask(input) {
      const [key, value] = input.taskId
        ? ['task_id', input.taskId]
        : input.childRunId
          ? ['child_run_id', input.childRunId]
          : ['child_session_id', input.childSessionId];
      return value
        ? task(
            db
              .prepare(
                `SELECT ${TASK} FROM subagent_tasks WHERE ${key}=? ORDER BY created_at DESC,task_id DESC LIMIT 1`,
              )
              .get(value),
          )
        : null;
    },
    bindAgentRun(input) {
      return transaction(() => {
        const t = required(input.taskId);
        if (t.childRunId === input.runId && t.status === 'running') return t;
        const run = db.prepare('SELECT session_id FROM runs WHERE run_id=?').get(input.runId);
        if (t.status !== 'queued' || t.stopRequested || run?.session_id !== t.childSessionId)
          fail('subagent-admission-conflict', '子任务不可启动');
        db.prepare("UPDATE subagent_tasks SET child_run_id=?,status='running' WHERE task_id=?").run(
          input.runId,
          input.taskId,
        );
        db.prepare("INSERT INTO run_origins VALUES(?,'subagent')").run(input.runId);
        return required(input.taskId);
      });
    },
    finishAgentTask(input) {
      return transaction(() => {
        const t = required(input.taskId);
        if (!['queued', 'running'].includes(t.status)) return t;
        if (!['completed', 'failed', 'cancelled', 'interrupted'].includes(input.status))
          fail('subagent-status', '非法终态');
        db.prepare(
          'UPDATE subagent_tasks SET status=?,result=?,error_code=?,finished_at=? WHERE task_id=?',
        ).run(
          input.status,
          input.result.slice(-16000),
          input.errorCode ?? null,
          Date.now(),
          input.taskId,
        );
        const saved = required(input.taskId);
        resultEvent(saved);
        return saved;
      });
    },
    cancelAgentTask(taskId) {
      return transaction(() => {
        const t = required(taskId);
        if (!['queued', 'running'].includes(t.status)) return t;
        db.prepare('UPDATE subagent_tasks SET stop_requested=1 WHERE task_id=?').run(taskId);
        if (t.status === 'queued') {
          db.prepare(
            "UPDATE subagent_tasks SET status='cancelled',finished_at=? WHERE task_id=?",
          ).run(Date.now(), taskId);
          resultEvent(required(taskId));
        }
        return required(taskId);
      });
    },
    cancelAgentChildren(runId) {
      return transaction(() => {
        // Closing admission and marking every current child are one durable boundary.
        db.prepare('INSERT OR IGNORE INTO subagent_inbox_closed VALUES(?)').run(runId);
        const tasks = db
          .prepare(
            `SELECT ${TASK} FROM subagent_tasks WHERE parent_run_id=? AND status IN ('queued','running')`,
          )
          .all(runId)
          .map((row) => task(row)!);
        for (const t of tasks) {
          db.prepare('UPDATE subagent_tasks SET stop_requested=1 WHERE task_id=?').run(t.taskId);
          if (t.status === 'queued') {
            db.prepare(
              "UPDATE subagent_tasks SET status='cancelled',finished_at=? WHERE task_id=?",
            ).run(Date.now(), t.taskId);
            resultEvent(required(t.taskId));
          }
        }
        return tasks.map((t) => required(t.taskId));
      });
    },
    getAgentSend(input) {
      const row = db
        .prepare(
          `
        SELECT task_id,agent_id,task AS text FROM subagent_tasks WHERE root_session_id=? AND execution_id=?
        UNION ALL
        SELECT t.task_id,t.agent_id,e.text FROM subagent_events e JOIN subagent_tasks t ON t.task_id=e.task_id
        WHERE t.root_session_id=? AND e.request_key=? AND e.kind='steer'
        LIMIT 1
      `,
        )
        .get(input.rootSessionId, input.requestKey, input.rootSessionId, input.requestKey);
      if (!row) return null;
      if (row.agent_id !== input.agentId || row.text !== input.message)
        fail('subagent-request-conflict', '消息参数不一致');
      return required(String(row.task_id));
    },
    addAgentEvent(input) {
      return transaction(() => {
        if (input.text.length > 20000) fail('subagent-message-too-large', '消息过长');
        if (input.kind === 'steer' && input.taskId) {
          const previous = db
            .prepare(`SELECT ${EVENT} FROM subagent_events WHERE task_id=? AND request_key=?`)
            .get(input.taskId, input.requestKey);
          if (previous) {
            if (previous.text !== input.text) fail('subagent-request-conflict', '消息参数不一致');
            return event(previous);
          }
          const t = required(input.taskId);
          if (
            t.stopRequested ||
            !['queued', 'running'].includes(t.status) ||
            (t.childRunId &&
              db.prepare('SELECT 1 FROM subagent_inbox_closed WHERE run_id=?').get(t.childRunId))
          )
            fail('subagent-task-closing', '子任务正在完成');
          input = { ...input, runId: t.childRunId ?? t.parentRunId };
        }
        const existing = db
          .prepare(`SELECT ${EVENT} FROM subagent_events WHERE run_id=? AND request_key=?`)
          .get(input.runId, input.requestKey);
        if (existing) {
          if (existing.text !== input.text || existing.kind !== input.kind)
            fail('subagent-request-conflict', '消息参数不一致');
          return event(existing);
        }
        if (db.prepare('SELECT 1 FROM subagent_inbox_closed WHERE run_id=?').get(input.runId))
          fail('subagent-parent-closing', '运行正在结束，请结束后再追加任务');
        if (
          db.prepare('SELECT status FROM runs WHERE run_id=?').get(input.runId)?.status !==
          'running'
        )
          fail('subagent-parent-inactive', '运行已结束');
        if (
          Number(
            db
              .prepare('SELECT count(*) n FROM subagent_events WHERE run_id=? AND acknowledged=0')
              .get(input.runId)!.n,
          ) >= 64
        )
          fail('subagent-inbox-full', '待处理消息已满');
        const r = db
          .prepare(
            'INSERT INTO subagent_events(run_id,task_id,kind,text,request_key) VALUES(?,?,?,?,?)',
          )
          .run(input.runId, input.taskId ?? null, input.kind, input.text, input.requestKey);
        if (input.notifyParent && input.taskId)
          noticeParent(required(input.taskId), input.text, input.requestKey);
        return event(
          db
            .prepare(`SELECT ${EVENT} FROM subagent_events WHERE event_id=?`)
            .get(r.lastInsertRowid),
        );
      });
    },
    pendingAgentEvents(sessionId) {
      return db
        .prepare(
          `SELECT ${EVENT} FROM subagent_events WHERE acknowledged=0 AND (run_id IN (SELECT run_id FROM runs WHERE session_id=?) OR (kind='steer' AND task_id IN (SELECT task_id FROM subagent_tasks WHERE child_session_id=?))) ORDER BY event_id`,
        )
        .all(sessionId, sessionId)
        .map(event);
    },
    readAgentEvents(input) {
      return db
        .prepare(
          `SELECT ${EVENT} FROM subagent_events WHERE ${input.delivered ? 'delivery_run_id' : 'run_id'}=? ${input.delivered ? 'AND acknowledged=1' : input.pending ? 'AND acknowledged=0' : ''} ORDER BY event_id`,
        )
        .all(input.runId)
        .map(event);
    },
    stageAgentEvents(input) {
      transaction(() => {
        for (const id of input.eventIds)
          db.prepare(
            'UPDATE subagent_events SET delivered_step=?,delivery_run_id=?,before_part_ordinal=? WHERE event_id=? AND run_id=? AND acknowledged=0',
          ).run(
            input.stepId,
            input.deliveryRunId ?? input.runId,
            input.beforePartOrdinal ?? null,
            id,
            input.runId,
          );
      });
    },
    acknowledgeAgentEvents(stepId) {
      db.prepare('UPDATE subagent_events SET acknowledged=1 WHERE delivered_step=?').run(stepId);
    },
    setAgentWaiting(input) {
      db.prepare(
        'INSERT INTO subagent_waits VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET waiting=excluded.waiting',
      ).run(input.runId, Number(input.waiting));
    },
    isAgentWaiting(runId) {
      return Boolean(
        db.prepare('SELECT waiting FROM subagent_waits WHERE run_id=?').get(runId)?.waiting,
      );
    },
    closeAgentInbox(runId) {
      return transaction(() => {
        const child = task(
          db.prepare(`SELECT ${TASK} FROM subagent_tasks WHERE child_run_id=?`).get(runId),
        );
        const session = db
          .prepare('SELECT session_id FROM runs WHERE run_id=?')
          .get(runId)?.session_id;
        if (
          db
            .prepare(
              "SELECT 1 FROM subagent_events WHERE acknowledged=0 AND ((run_id IN (SELECT run_id FROM runs WHERE session_id=?) AND (kind='result' OR task_id IS NULL)) OR (kind='steer' AND task_id IN (SELECT task_id FROM subagent_tasks WHERE child_session_id=?)))",
            )
            .get(session ?? '', session ?? '')
        )
          return false;
        if (
          child &&
          db
            .prepare(
              "SELECT 1 FROM subagent_events WHERE run_id=? AND task_id=? AND acknowledged=0 AND kind='steer'",
            )
            .get(child.parentRunId, child.taskId)
        )
          return false;
        if (
          db
            .prepare(
              "SELECT 1 FROM subagent_tasks WHERE parent_run_id=? AND status IN ('queued','running')",
            )
            .get(runId)
        )
          return false;
        db.prepare('INSERT OR IGNORE INTO subagent_inbox_closed VALUES(?)').run(runId);
        return true;
      });
    },
    setAgentWriteWaiting(input) {
      db.prepare(
        'INSERT INTO subagent_write_waits VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET waiting=excluded.waiting',
      ).run(input.runId, Number(input.waiting));
    },
    getAgentUsage(runId) {
      const fields = {
        inputTokens: 'input_tokens',
        outputTokens: 'output_tokens',
        totalTokens: 'total_tokens',
        reasoningTokens: 'reasoning_tokens',
        cacheReadTokens: 'cache_read_tokens',
        cacheWriteTokens: 'cache_write_tokens',
      } as const;
      const columns = Object.values(fields).join(',');
      const entries = db
        .prepare(
          `WITH usage AS (
        SELECT run_id,0 summary,${columns} FROM model_attempts
        UNION ALL SELECT run_id,1 summary,${columns} FROM context_compaction_attempts
      ), tree AS (SELECT ? run_id UNION SELECT child_run_id FROM subagent_tasks WHERE parent_run_id=? AND child_run_id IS NOT NULL)
      SELECT tree.run_id runId,t.task_id taskId,coalesce(t.title,'') title,count(u.run_id) requests,coalesce(sum(u.summary),0) summaryRequests,
      ${Object.entries(fields)
        .map(
          ([key, col]) =>
            `CASE WHEN count(u.run_id)=0 THEN 0 WHEN count(u.${col})=count(u.run_id) THEN sum(u.${col}) ELSE NULL END ${key}`,
        )
        .join(',')}
      FROM tree LEFT JOIN usage u ON u.run_id=tree.run_id LEFT JOIN subagent_tasks t ON t.child_run_id=tree.run_id GROUP BY tree.run_id ORDER BY t.task_id NULLS FIRST`,
        )
        .all(runId, runId)
        .map((row) => ({
          runId: String(row.runId),
          taskId: row.taskId === null ? null : String(row.taskId),
          title: String(row.title),
          requests: Number(row.requests),
          summaryRequests: Number(row.summaryRequests),
          tokens: Object.fromEntries(
            Object.keys(fields).map((key) => [key, row[key] === null ? null : Number(row[key])]),
          ) as AgentUsage['tokens'],
        }));
      return {
        entries,
        total: {
          requests: entries.reduce((n, e) => n + e.requests, 0),
          summaryRequests: entries.reduce((n, e) => n + e.summaryRequests, 0),
          tokens: Object.fromEntries(
            Object.keys(fields).map((key) => {
              const k = key as keyof typeof fields;
              return [
                key,
                entries.some((e) => e.tokens[k] === null)
                  ? null
                  : entries.reduce((n, e) => n + e.tokens[k]!, 0),
              ];
            }),
          ) as AgentUsage['tokens'],
        },
      };
    },
    recoverAgentTasks() {
      transaction(() => {
        const all = db
          .prepare(`SELECT ${TASK} FROM subagent_tasks WHERE status IN ('queued','running')`)
          .all()
          .map((r) => task(r)!);
        for (const t of all) {
          const run = t.childRunId
            ? db
                .prepare('SELECT status,output_message_id,error_code FROM runs WHERE run_id=?')
                .get(t.childRunId)
            : null;
          const terminal = run && ['completed', 'failed', 'cancelled'].includes(String(run.status));
          const content = terminal
            ? db
                .prepare('SELECT content FROM messages WHERE message_id=?')
                .get(String(run.output_message_id))?.content
            : null;
          db.prepare(
            'UPDATE subagent_tasks SET status=?,result=?,finished_at=?,error_code=? WHERE task_id=?',
          ).run(
            terminal ? String(run.status) : 'interrupted',
            content ? String(content).slice(-16000) : null,
            Date.now(),
            terminal ? (run.error_code ?? null) : 'process-interrupted',
            t.taskId,
          );
          resultEvent(required(t.taskId));
        }
        db.prepare('UPDATE subagent_waits SET waiting=0').run();
      });
    },
  };
}
