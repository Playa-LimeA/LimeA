import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ToolExecutionPolicy } from '../../harness/ports/tool-store.ts';
import { permissionModeSchema } from '../../shared/contracts/workspaces.ts';
import { shellSnapshotSchema } from '../../shared/contracts/commands.ts';
import { fail } from './errors.ts';

const policySchema = z
  .object({
    executionId: z.string().min(1).max(192),
    permissionMode: permissionModeSchema,
    shellSnapshot: shellSnapshotSchema.optional(),
  })
  .strict();

export function createToolPolicyRecorder(db: DatabaseSync, transact: <T>(action: () => T) => T) {
  return (value: ToolExecutionPolicy): ToolExecutionPolicy | null => {
    const input = policySchema.parse(value);
    return transact(() => {
      const previous = db
        .prepare(
          'SELECT permission_mode,shell_snapshot FROM tool_execution_policies WHERE execution_id=?',
        )
        .get(input.executionId);
      if (previous)
        return {
          executionId: input.executionId,
          permissionMode: permissionModeSchema.parse(previous['permission_mode']),
          ...(previous['shell_snapshot']
            ? {
                shellSnapshot: shellSnapshotSchema.parse(
                  JSON.parse(String(previous['shell_snapshot'])),
                ),
              }
            : {}),
        };
      const tool = db
        .prepare(
          "SELECT t.name,t.status,r.status AS run_status,coalesce(CASE WHEN s.workspace_bound_at IS NOT NULL THEN s.permission_mode ELSE r.permission_mode END,'request') AS permission_mode FROM tool_executions t JOIN runs r ON r.run_id=t.run_id JOIN sessions s ON s.session_id=r.session_id WHERE t.execution_id=?",
        )
        .get(input.executionId);
      if (
        !tool ||
        !['queued', 'running'].includes(String(tool['status'])) ||
        tool['run_status'] !== 'running' ||
        tool['name'] === 'job'
      )
        fail('tool-policy-conflict', '工具已不处于可确定执行策略的状态');
      if (tool['permission_mode'] !== input.permissionMode) return null;
      if (tool['name'] === 'shell' && !input.shellSnapshot)
        fail('tool-policy-conflict', '命令缺少实际解释器快照');
      db.prepare(
        'INSERT INTO tool_execution_policies(execution_id,permission_mode,shell_snapshot,captured_at) VALUES(?,?,?,?)',
      ).run(
        input.executionId,
        input.permissionMode,
        input.shellSnapshot ? JSON.stringify(input.shellSnapshot) : null,
        Date.now(),
      );
      return input;
    });
  };
}
