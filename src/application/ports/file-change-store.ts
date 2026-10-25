import type { BeginFileChange } from '../../harness/ports/file-change-recorder.ts';
import type {
  FileChangeDiff,
  FileChangeDiffRequest,
} from '../../shared/contracts/file-change-diff.ts';
import type {
  FileChangeCard,
  FileChangeCardRequest,
  LatestFileChangesRequest,
  FileChangeRewindAction,
  FileChangeRewindItemResult,
  FileChangeRewindStatus,
} from '../../shared/contracts/file-changes.ts';

export type FileChangeState = 'intent' | 'committed' | 'abandoned' | 'unknown';

export interface FileChangeRecord {
  changeId: string;
  sessionId: string;
  runId: string;
  messageId: string;
  workspaceRoot: string;
  path: string;
  absolutePath: string;
  existedBefore: boolean;
  beforeSha: string | null;
  afterSha: string;
  beforeBlob: string | null;
  afterBlob: string | null;
  writeAdded: number;
  writeDeleted: number;
  state: FileChangeState;
  createdAt: number;
  committedAt: number | null;
}

export interface FileChangeRewindContext {
  runStatus: 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted' | null;
  /** 同会话此刻是否有运行中的 run；撤销期间不允许并发写入。 */
  hasRunningRun: boolean;
  /** 该会话最近一个含 committed 快照的 run。 */
  latestRunId: string | null;
  activeRewind: { rewindId: string; status: 'pending' | 'applied' | 'unknown' } | null;
  /** 同会话是否有正在执行的撤销；撤销期间不允许并发再撤。 */
  hasPendingRewind: boolean;
  /** 该 run 全部未放弃的快照，按 created_at、change_id 升序。 */
  changes: FileChangeRecord[];
}

export interface FileChangeRewindPlanItem {
  changeId: string;
  action: FileChangeRewindAction;
  expectedSha: string;
}

export interface FileChangeRewindRecord {
  rewindId: string;
  sessionId: string;
  runId: string;
  status: FileChangeRewindStatus;
  reason: string | null;
  createdAt: number;
  finishedAt: number | null;
  items: {
    changeId: string;
    path: string;
    absolutePath: string;
    action: FileChangeRewindAction;
    expectedSha: string | null;
    beforeSha: string | null;
    afterSha: string;
    journalSha: string | null;
    journalBlob: string | null;
    result: FileChangeRewindItemResult;
  }[];
}

/** 文件改动记录仓储；磁盘读取与核对在后台进程完成，这里只管事实状态。 */
export interface FileChangeStore {
  beginFileChange(input: BeginFileChange): Promise<{ changeId: string; recordable: boolean }>;
  abandonFileChange(changeId: string): Promise<void>;
  /** 只允许从 intent 收敛到终态；其他状态保持幂等。 */
  settleFileChange(input: {
    changeId: string;
    state: Exclude<FileChangeState, 'intent'>;
  }): Promise<void>;
  getFileChange(changeId: string): Promise<FileChangeRecord | null>;
  listFileChangeIntents(input: { limit: number }): Promise<FileChangeRecord[]>;
  /** 只扫描指定 run 的 intent，供卡片与撤销前核对。 */
  listFileChangeRunIntents(input: {
    sessionId: string;
    runId: string;
    limit: number;
  }): Promise<FileChangeRecord[]>;
  /** 按轮聚合卡片：列全部未放弃的快照，非 committed 的整卡不可撤销。 */
  queryFileChangeCard(input: FileChangeCardRequest): Promise<FileChangeCard>;
  /** 按会话轮次查找最新的非空卡片，不受已加载消息分页影响。 */
  queryLatestFileChangeCard(input: LatestFileChangesRequest): Promise<FileChangeCard | null>;
  /** 只读该轮记录的前后快照，不读取磁盘当前内容。 */
  queryFileChangeDiff(input: FileChangeDiffRequest): Promise<FileChangeDiff>;
  /** 读取撤销预览与执行所需的 run、撤销记录与该轮快照。 */
  loadFileChangeRewindContext(input: {
    sessionId: string;
    runId: string;
  }): Promise<FileChangeRewindContext>;
  /** 插入 pending 撤销与全部 items；同 rewindId 已存在时返回 false。 */
  beginFileChangeRewind(input: {
    rewindId: string;
    sessionId: string;
    runId: string;
    plan: FileChangeRewindPlanItem[];
  }): Promise<boolean>;
  /** 写盘前把磁盘当前内容存为 journal blob 并记到 item 上。 */
  recordFileChangeRewindJournal(input: {
    rewindId: string;
    changeId: string;
    content: string;
  }): Promise<void>;
  /** 落定单个 item；返回是否真的更新了一行（非法迁移或已落定时为 false）。 */
  settleFileChangeRewindItem(input: {
    rewindId: string;
    changeId: string;
    result: Exclude<FileChangeRewindItemResult, 'pending'>;
  }): Promise<boolean>;
  settleFileChangeRewind(input: {
    rewindId: string;
    status: Exclude<FileChangeRewindStatus, 'pending'>;
    reason: string | null;
  }): Promise<void>;
  getFileChangeRewind(input: { rewindId: string }): Promise<FileChangeRewindRecord | null>;
  /** 读取 blob 的 UTF-8 内容；不存在返回 null。 */
  readFileChangeBlob(input: { sha: string }): Promise<string | null>;
  /** 启动维护：收敛崩溃遗留的撤销、清理软上限外的元数据、回收孤儿 blob。 */
  maintainFileChanges(): Promise<{ prunedSnapshots: number; removedBlobs: number }>;
}
