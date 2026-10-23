/** 文件改动记录端口：先记意图、写盘后再确认。 */
export interface BeginFileChange {
  sessionId: string;
  runId: string;
  messageId: string;
  executionId: string;
  stepId: string;
  workspaceRoot: string;
  /** 展示用路径：工作区内相对路径，区外为绝对路径。 */
  path: string;
  /** 写入前解析出的真实路径，撤销时需要复核。 */
  absolutePath: string;
  existedBefore: boolean;
  beforeContent: string | null;
  /** 读取时拿到的 sha256；用于确认改动前内容能按字节原样还原。 */
  beforeRevision: string | null;
  afterContent: string;
  writeAdded: number;
  writeDeleted: number;
}

export interface FileChangeRecorder {
  begin(input: BeginFileChange): Promise<{ changeId: string; recordable: boolean }>;
  commit(changeId: string, writtenPath: string): Promise<void>;
  abandon(changeId: string): Promise<void>;
  /** 只核对该 run 的 intent；读卡片与撤销预览前各调用一次。 */
  reconcileRun(sessionId: string, runId: string): Promise<{ settled: number }>;
}
