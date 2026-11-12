import type {
  FileChangeRecord,
  FileChangeRewindPlanItem,
  FileChangeRewindRecord,
  FileChangeStore,
} from '../ports/file-change-store.ts';
import type { FileChangeRecorder } from '../../harness/ports/file-change-recorder.ts';
import type {
  FileMutationStore,
  FileReadScope,
  FileSnapshot,
  FileTarget,
} from '../../harness/ports/file-reader.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type { WorkspacePaths } from '../ports/workspace-paths.ts';
import { pathsMatch } from './workspace-rules.ts';
import {
  fileChangePreviewRequestSchema,
  fileChangePreviewSchema,
  fileChangeRewindRequestSchema,
  fileChangeRewindSchema,
  type FileChangeCardStatus,
  type FileChangePreview,
  type FileChangePreviewBlockReason,
  type FileChangePreviewRequest,
  type FileChangeRewind,
  type FileChangeRewindAction,
  type FileChangeRewindRequest,
  type FileChangeUnsafeReason,
} from '../../shared/contracts/file-changes.ts';

const PREVIEW_TIMEOUT_MS = 60_000;
const APPLY_TIMEOUT_MS = 120_000;
/** 撤销计划要整段写进数据库，控制在 64 KiB 以内。 */
const MAX_REWIND_FILES = 300;

interface PreparedFile {
  /** 执行时使用的快照：该路径的最后一条。 */
  changeId: string;
  path: string;
  absolutePath: string;
  workspaceRoot: string;
  action: FileChangeRewindAction;
  existedBefore: boolean;
  /** 磁盘上应仍处于的 sha，即该路径最后一条的 after_sha。 */
  expectedSha: string;
  /** restore 用的改动前 sha，也是补偿写回的期望值。 */
  beforeSha: string | null;
  beforeBlob: string | null;
  createdAt: number;
  /** null 表示该文件核对通过。 */
  reason: FileChangeUnsafeReason | null;
}

interface PreflightResult {
  canApply: boolean;
  status: FileChangeCardStatus;
  reason: FileChangePreviewBlockReason | null;
  activeRewindId: string | null;
  files: PreparedFile[];
}

/** 撤销涉及的磁盘写入；与数据库状态分离，便于单独测试。 */
export interface FileChangeRewindService {
  preview(input: FileChangePreviewRequest): Promise<FileChangePreview>;
  apply(input: FileChangeRewindRequest): Promise<FileChangeRewind>;
}

export function createFileChangeRewindService(options: {
  store: FileChangeStore;
  files: FileMutationStore;
  /** 核对工作区真实路径，由后台装配注入基础设施实现。 */
  paths: Pick<WorkspacePaths, 'canonicalWorkspace'>;
  recorder: Pick<FileChangeRecorder, 'reconcileRun'> & { isReconciled(): boolean };
}): FileChangeRewindService {
  const { store, files: filesStore, recorder } = options;

  const scope = (workspaceRoot: string, signal: AbortSignal): FileReadScope => ({
    workspaceRoot,
    signal,
    fullAccess: true,
  });

  const preflight = async (
    input: { sessionId: string; runId: string },
    signal: AbortSignal,
  ): Promise<PreflightResult> => {
    const blocked = (
      reason: FileChangePreviewBlockReason,
      status: FileChangeCardStatus,
      activeRewindId: string | null = null,
    ): PreflightResult => ({ canApply: false, status, reason, activeRewindId, files: [] });

    if (!recorder.isReconciled()) return blocked('startup_pending', 'unknown');
    let context = await store.loadFileChangeRewindContext(input);
    if (!context.runStatus) return blocked('run_missing', 'unknown');
    if (context.runStatus === 'running') return blocked('run_not_finished', 'unknown');
    if (context.hasRunningRun) return blocked('run_in_progress', 'unknown');
    if (context.latestRunId !== input.runId) return blocked('run_not_latest', 'available');
    if (context.activeRewind) {
      const { rewindId, status } = context.activeRewind;
      if (status === 'applied') return blocked('rewind_applied', 'reverted', rewindId);
      return blocked(
        status === 'pending' ? 'rewind_pending' : 'rewind_unknown',
        'unknown',
        rewindId,
      );
    }
    if (context.hasPendingRewind) return blocked('rewind_pending', 'unknown');

    // 先核对本轮残留的 intent，避免把「可能已写入」的信号当成确定结论。
    await recorder.reconcileRun(input.sessionId, input.runId);
    context = await store.loadFileChangeRewindContext(input);
    const changes = context.changes.filter((row) => row.state !== 'abandoned');
    if (changes.length === 0) return blocked('no_changes', 'available');

    const groups = groupChanges(changes);
    const files: PreparedFile[] = [];
    for (const group of groups) {
      const prepared = await prepareGroup(group, filesStore, options.paths, signal);
      // 一轮内改完又改回原内容的不需要撤销，也不在卡片里出现。
      const first = group[0]!;
      const last = group[group.length - 1]!;
      if (
        prepared.reason === null &&
        first.existedBefore &&
        first.beforeSha !== null &&
        first.beforeSha === last.afterSha
      )
        continue;
      files.push(prepared);
    }

    if (files.length === 0) return blocked('no_changes', 'available');
    // 计划要整段存进数据库并受 64 KiB 上限约束，文件过多时只允许逐个文件处理。
    if (files.length > MAX_REWIND_FILES) return blocked('too_many_files', 'available');
    files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    const canApply = files.every((file) => file.reason === null);
    let status: FileChangeCardStatus = 'available';
    if (files.some((file) => file.reason === 'state_unknown')) status = 'unknown';
    else if (files.some((file) => file.reason === 'rollback_unavailable')) status = 'not_undoable';
    return { canApply, status, reason: null, activeRewindId: null, files };
  };

  const toResult = (record: FileChangeRewindRecord): FileChangeRewind =>
    fileChangeRewindSchema.parse({
      rewindId: record.rewindId,
      sessionId: record.sessionId,
      runId: record.runId,
      status: record.status,
      reason: record.reason,
      files: record.items.map((item) => ({
        path: item.path,
        action: item.action,
        result: item.result,
      })),
    });

  const readCurrent = async (file: PreparedFile, signal: AbortSignal): Promise<string> => {
    const signalScope = scope(file.workspaceRoot, signal);
    const target = await filesStore.resolve(file.absolutePath, signalScope);
    if (!target.exists || !pathsMatch(target.path, file.absolutePath))
      throw new FileReadError('path_unresolved');
    const snapshot = await filesStore.read(target.path, signalScope);
    if (!snapshot) throw new FileReadError('file_missing');
    if (snapshot.revision !== file.expectedSha) throw new FileReadError('external_modified');
    return snapshot.content;
  };

  /** 单项状态落库失败不抛出，由调用方统一收敛整轮状态；返回是否真的落定。 */
  const settleItem = async (
    rewindId: string,
    changeId: string,
    result: 'restored' | 'deleted' | 'skipped' | 'failed' | 'unknown',
  ): Promise<boolean> => {
    try {
      return await store.settleFileChangeRewindItem({ rewindId, changeId, result });
    } catch {
      return false;
    }
  };

  const execute = async (
    request: { sessionId: string; runId: string; rewindId: string },
    plan: PreparedFile[],
  ): Promise<FileChangeRewind> => {
    // 逆序执行：后发生的改动先撤回，补偿也按同一顺序反过来。
    const ordered = [...plan].sort(
      (left, right) =>
        right.createdAt - left.createdAt || right.changeId.localeCompare(left.changeId),
    );
    const items: FileChangeRewindPlanItem[] = ordered.map((file) => ({
      changeId: file.changeId,
      action: file.action,
      expectedSha: file.expectedSha,
    }));
    const inserted = await store.beginFileChangeRewind({
      rewindId: request.rewindId,
      sessionId: request.sessionId,
      runId: request.runId,
      plan: items,
    });
    if (!inserted) {
      const existing = await store.getFileChangeRewind({ rewindId: request.rewindId });
      if (existing) return toResult(existing);
      throw new FileReadError('file-change-rewind-conflict');
    }

    const signal = AbortSignal.timeout(APPLY_TIMEOUT_MS);
    const completed: { file: PreparedFile; journal: string }[] = [];
    // 只有确认写进数据库的终态才算数；任何异常都要由 finally 兜成 unknown，绝不留在 pending。
    let terminal: 'applied' | 'failed' | 'unknown' | null = null;
    try {
      for (let index = 0; index < ordered.length; index++) {
        const file = ordered[index]!;
        const signalScope = scope(file.workspaceRoot, signal);
        // 写盘成功就进补偿队列；落定失败时必须知道这个文件已经动过。
        let written = false;
        try {
          // 写前再校验一次 sha，覆盖预览与执行之间的窗口。
          const current = await readCurrent(file, signal);
          const before =
            file.action === 'restore'
              ? await store.readFileChangeBlob({ sha: file.beforeBlob! })
              : null;
          if (file.action === 'restore' && before === null)
            throw new FileReadError('rollback_unavailable');
          await store.recordFileChangeRewindJournal({
            rewindId: request.rewindId,
            changeId: file.changeId,
            content: current,
          });
          if (file.action === 'restore') {
            await filesStore.write(
              {
                path: file.absolutePath,
                content: before!,
                expectedRevision: file.expectedSha,
                resolvedPath: file.absolutePath,
              },
              signalScope,
            );
          } else {
            await filesStore.delete(
              {
                path: file.absolutePath,
                expectedSha: file.expectedSha,
                resolvedPath: file.absolutePath,
              },
              signalScope,
            );
          }
          // 先登记再落定：条目写库失败时，补偿也必须覆盖这个已经写盘的文件。
          completed.push({ file, journal: current });
          written = true;
          const settled = await store.settleFileChangeRewindItem({
            rewindId: request.rewindId,
            changeId: file.changeId,
            result: file.action === 'restore' ? 'restored' : 'deleted',
          });
          if (!settled) throw new FileReadError('file-change-rewind-settle-missing');
        } catch (error) {
          const reason = errorCode(error);
          // 删除已生效但文件只剩临时路径时，磁盘没有回到撤销前，只能算未知。
          const orphan = reason === 'file-delete-orphan';
          // 写盘已成功的项由补偿结果决定终态，不能直接标 failed；落定失败整轮必须 unknown。
          let itemsSettled = written
            ? false
            : await settleItem(request.rewindId, file.changeId, orphan ? 'unknown' : 'failed');
          const { compensated, unknown } = await compensate(completed, signal);
          // 被补偿回滚的项改记 skipped；补偿失败的项按未知保留 journal 供人工核对。
          for (const changeId of compensated)
            itemsSettled =
              (await settleItem(request.rewindId, changeId, 'skipped')) && itemsSettled;
          for (const changeId of unknown)
            itemsSettled =
              (await settleItem(request.rewindId, changeId, 'unknown')) && itemsSettled;
          // 还没执行的项不会再有动作，一并收敛，不能留给启动维护去刷成 unknown。
          for (const pending of ordered.slice(index + 1))
            itemsSettled =
              (await settleItem(request.rewindId, pending.changeId, 'skipped')) && itemsSettled;
          // failed 的语义是磁盘确实回到撤销前、可以换新 rewindId 重试。
          const status: 'failed' | 'unknown' =
            orphan || unknown.length > 0 || !itemsSettled ? 'unknown' : 'failed';
          const detail = errorDetail(error);
          await store.settleFileChangeRewind({
            rewindId: request.rewindId,
            status,
            reason: detail === null ? reason : `${reason}:${detail}`,
          });
          terminal = status;
          const record = await store.getFileChangeRewind({ rewindId: request.rewindId });
          if (!record) throw error;
          return toResult(record);
        }
      }

      await store.settleFileChangeRewind({
        rewindId: request.rewindId,
        status: 'applied',
        reason: null,
      });
      terminal = 'applied';
      const record = await store.getFileChangeRewind({ rewindId: request.rewindId });
      if (!record) throw new FileReadError('file-change-rewind-missing');
      return toResult(record);
    } finally {
      if (terminal === null)
        await store
          .settleFileChangeRewind({
            rewindId: request.rewindId,
            status: 'unknown',
            reason: 'file-change-rewind-aborted',
          })
          .catch((error: unknown) => {
            // 数据库此刻不可写：留给重启维护把 pending 收敛为 unknown，但不能静默吞掉。
            console.error('[LimeA] 文件撤销未能写入终态，等待重启收敛', error);
          });
    }
  };

  /** 用 journal 逆序补偿：尽量把磁盘拉回撤销前，并逐项返回结果。 */
  const compensate = async (
    completed: { file: PreparedFile; journal: string }[],
    signal: AbortSignal,
  ): Promise<{ compensated: string[]; unknown: string[] }> => {
    const compensated: string[] = [];
    const unknown: string[] = [];
    for (const done of [...completed].reverse()) {
      try {
        await filesStore.write(
          {
            path: done.file.absolutePath,
            content: done.journal,
            expectedRevision: done.file.action === 'restore' ? done.file.beforeSha : null,
            resolvedPath: done.file.absolutePath,
          },
          scope(done.file.workspaceRoot, signal),
        );
        compensated.push(done.file.changeId);
      } catch {
        // 单项失败不阻断其余补偿，最后统一收敛为未知。
        unknown.push(done.file.changeId);
      }
    }
    return { compensated, unknown };
  };

  return {
    async preview(value) {
      const input = fileChangePreviewRequestSchema.parse(value);
      const signal = AbortSignal.timeout(PREVIEW_TIMEOUT_MS);
      const result = await preflight(input, signal);
      return fileChangePreviewSchema.parse({
        sessionId: input.sessionId,
        runId: input.runId,
        canApply: result.canApply,
        status: result.status,
        reason: result.reason,
        files: result.files.map((file) => ({
          path: file.path,
          action: file.action,
          existedBefore: file.existedBefore,
          safe: file.reason === null,
          reason: file.reason,
        })),
      });
    },
    async apply(value) {
      const input = fileChangeRewindRequestSchema.parse(value);
      const existing = await store.getFileChangeRewind({ rewindId: input.rewindId });
      if (existing) {
        if (existing.sessionId !== input.sessionId || existing.runId !== input.runId)
          throw new FileReadError('file-change-rewind-mismatch');
        return toResult(existing);
      }

      const signal = AbortSignal.timeout(APPLY_TIMEOUT_MS);
      const result = await preflight({ sessionId: input.sessionId, runId: input.runId }, signal);
      if (!result.canApply) {
        // 已经撤过或正在撤：返回既有状态，方便调用方把重试当成幂等。
        if (result.activeRewindId) {
          const active = await store.getFileChangeRewind({ rewindId: result.activeRewindId });
          if (active && active.runId === input.runId) return toResult(active);
        }
        const unsafe = result.files.find((file) => file.reason !== null)?.reason;
        throw new FileReadError(result.reason ?? unsafe ?? 'file-change-rewind-blocked');
      }
      return execute(input, result.files);
    },
  };
}

/** 同一路径可能被一轮里多次写入，只留一条；Windows 路径不区分大小写。 */
function groupChanges(rows: FileChangeRecord[]): FileChangeRecord[][] {
  const groups = new Map<string, FileChangeRecord[]>();
  for (const row of rows) {
    const key = process.platform === 'win32' ? row.absolutePath.toLowerCase() : row.absolutePath;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()];
}

async function prepareGroup(
  group: FileChangeRecord[],
  files: FileMutationStore,
  paths: Pick<WorkspacePaths, 'canonicalWorkspace'>,
  signal: AbortSignal,
): Promise<PreparedFile> {
  const first = group[0]!;
  const last = group[group.length - 1]!;
  const base: PreparedFile = {
    changeId: last.changeId,
    path: first.path,
    absolutePath: first.absolutePath,
    workspaceRoot: first.workspaceRoot,
    action: first.existedBefore ? 'restore' : 'delete',
    existedBefore: first.existedBefore,
    expectedSha: last.afterSha,
    beforeSha: first.beforeSha,
    beforeBlob: first.beforeBlob,
    createdAt: last.createdAt,
    reason: null,
  };
  const unsafe = (reason: FileChangeUnsafeReason): PreparedFile => ({ ...base, reason });

  if (group.some((row) => row.state !== 'committed')) return unsafe('state_unknown');
  for (let index = 1; index < group.length; index++) {
    if (group[index]!.beforeSha !== group[index - 1]!.afterSha) return unsafe('chain_broken');
  }
  // 改动前内容缺失、或撤销前磁盘内容存不进 journal（超限/被预算驱逐），都无法安全回滚。
  if ((first.existedBefore && !first.beforeBlob) || !last.afterBlob)
    return unsafe('rollback_unavailable');

  try {
    const canonical = await paths.canonicalWorkspace(first.workspaceRoot);
    if (!pathsMatch(canonical, first.workspaceRoot)) return unsafe('path_unresolved');
  } catch {
    return unsafe('path_unresolved');
  }

  const scope: FileReadScope = { workspaceRoot: first.workspaceRoot, signal, fullAccess: true };
  let target: FileTarget;
  try {
    target = await files.resolve(first.absolutePath, scope);
  } catch (error) {
    return unsafe(errorReason(error));
  }
  if (!target.exists) return unsafe('file_missing');
  if (!pathsMatch(target.path, first.absolutePath)) return unsafe('path_unresolved');
  let snapshot: FileSnapshot | null;
  try {
    snapshot = await files.read(target.path, scope);
  } catch (error) {
    return unsafe(errorReason(error));
  }
  if (!snapshot) return unsafe('file_missing');
  if (snapshot.revision !== last.afterSha) return unsafe('external_modified');
  return base;
}

/** 读盘前的障碍一律保守归类，避免把「可能已变」当成可撤销。 */
function errorReason(error: unknown): FileChangeUnsafeReason {
  const code = error instanceof FileReadError ? error.code : undefined;
  if (code === 'file-parent-missing' || code === 'file_missing' || code === 'read-file-missing')
    return 'file_missing';
  if (
    code === 'read-file-changed' ||
    code === 'read-binary-file' ||
    code === 'read-unsupported-encoding' ||
    code === 'file-unsupported-encoding'
  )
    return 'external_modified';
  if (
    code === 'file-target-invalid' ||
    code === 'file-target-symlink' ||
    code === 'file-write-path-changed' ||
    code === 'file-write-path-denied' ||
    code === 'workspace-changed'
  )
    return 'path_unresolved';
  // 权限、IO、扫描上限等读不出来的情况，无法证明可以安全还原。
  return 'rollback_unavailable';
}

function errorCode(error: unknown): string {
  if (error instanceof FileReadError) return error.code;
  if (typeof error === 'object' && error !== null && 'detail' in error) {
    const code = (error as { detail?: { code?: unknown } }).detail?.code;
    if (typeof code === 'string') return code;
  }
  return 'file-change-rewind-failed';
}

function errorDetail(error: unknown): string | null {
  if (error instanceof FileReadError && error.detail) return error.detail.slice(0, 512);
  return null;
}
