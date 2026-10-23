import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type {
  FileChangeRecord,
  FileChangeStore,
} from '../../application/ports/file-change-store.ts';
import type {
  BeginFileChange,
  FileChangeRecorder,
} from '../../harness/ports/file-change-recorder.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';

const RECONCILE_PAGE_SIZE = 200;

/** 把仓储的失败码原样交给工具层，避免统一落成 io-failed。 */
function rethrow(error: unknown): never {
  const code =
    typeof error === 'object' && error !== null && 'detail' in error
      ? (error as { detail?: { code?: unknown } }).detail?.code
      : undefined;
  if (typeof code === 'string' && code.startsWith('file-change-')) throw new FileReadError(code);
  throw error;
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function pathMatches(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function missing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

/**
 * 对照磁盘收敛 intent 状态；读取失败返回 null，保持 intent 等下次核对。
 * 判定口径与设计文档的崩溃核对表一致。
 */
async function inspect(
  record: FileChangeRecord,
): Promise<'committed' | 'abandoned' | 'unknown' | null> {
  try {
    const sha = digest(await readFile(record.absolutePath));
    if (sha === record.afterSha) return 'committed';
    if (record.beforeSha !== null && sha === record.beforeSha) return 'abandoned';
    return 'unknown';
  } catch (error) {
    if (missing(error)) return record.existedBefore ? 'unknown' : 'abandoned';
    return null;
  }
}

export interface FileChangeRecorderService extends FileChangeRecorder {
  /** 启动核对：只扫 intent 行，不自动重放任何写入。 */
  reconcile(): Promise<{ settled: number }>;
  /** 启动核对是否已完成；撤销前置条件之一。 */
  isReconciled(): boolean;
}

export function createFileChangeRecorder(store: FileChangeStore): FileChangeRecorderService {
  const settle = async (changeId: string, state: 'committed' | 'abandoned' | 'unknown') => {
    await store.settleFileChange({ changeId, state });
  };
  let reconciled = false;
  /** 分页核对某一批 intent；settle 之后这些行不再是 intent，循环自然收敛。 */
  const drain = async (load: () => Promise<FileChangeRecord[]>): Promise<{ settled: number }> => {
    let settled = 0;
    for (;;) {
      const records = await load();
      if (records.length === 0) break;
      let progressed = 0;
      for (const record of records) {
        const verdict = await inspect(record);
        if (!verdict) continue;
        await settle(record.changeId, verdict);
        progressed++;
      }
      settled += progressed;
      if (progressed === 0 || records.length < RECONCILE_PAGE_SIZE) break;
    }
    return { settled };
  };
  return {
    begin(input: BeginFileChange) {
      try {
        return store.beginFileChange(input);
      } catch (error) {
        return rethrow(error);
      }
    },
    async commit(changeId, writtenPath) {
      const record = await store.getFileChange(changeId);
      if (!record || record.state !== 'intent') return;
      // 路径兜底断言：写入工具已做过一次，这里不一致只能按未知处理。
      if (!pathMatches(record.absolutePath, writtenPath)) {
        await settle(changeId, 'unknown');
        return;
      }
      const verdict = await inspect(record);
      if (verdict) await settle(changeId, verdict);
    },
    async abandon(changeId) {
      try {
        await store.abandonFileChange(changeId);
      } catch (error) {
        rethrow(error);
      }
    },
    reconcileRun(sessionId, runId) {
      return drain(() =>
        store.listFileChangeRunIntents({ sessionId, runId, limit: RECONCILE_PAGE_SIZE }),
      );
    },
    async reconcile() {
      const result = await drain(() => store.listFileChangeIntents({ limit: RECONCILE_PAGE_SIZE }));
      reconciled = true;
      return result;
    },
    isReconciled() {
      return reconciled;
    },
  };
}
