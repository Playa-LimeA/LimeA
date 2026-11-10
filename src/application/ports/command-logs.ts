import type { Readable } from 'node:stream';
import type { CommandRecord } from '../../shared/contracts/commands.ts';

type CommandStream = 'stdout' | 'stderr';

/** 一次执行的日志捕获；计数在写入时同步推进，供运行记录持久化。 */
export interface CommandLogCapture {
  counts: Pick<
    CommandRecord,
    'stdoutBytes' | 'stderrBytes' | 'stdoutSaved' | 'stderrSaved' | 'captureTruncated'
  >;
  identities: Pick<CommandRecord, 'stdoutIdentity' | 'stderrIdentity'>;
  capture(stream: CommandStream, source: Readable, onLimit: () => void): Promise<void>;
  close(): Promise<void>;
}

/** 按字节游标读取的日志页；游标绑定日志版本、执行和流。 */
export interface CommandLogPage {
  text: string;
  startByte: number;
  endByte: number;
  more: boolean;
  nextCursor: string;
}

/** 命令原始输出日志：路径由执行 ID 派生，读写限定在日志根目录内。 */
export interface CommandLogs {
  paths(executionId: string): Pick<CommandRecord, 'stdoutPath' | 'stderrPath' | 'logVersion'>;
  page(
    record: CommandRecord,
    stream: CommandStream,
    cursor: 0 | string | undefined,
    maxBytes?: number,
  ): Promise<CommandLogPage>;
  create(record: CommandRecord): Promise<CommandLogCapture>;
  /** 有读取或清理在进行时返回 false，留待下次清理。 */
  remove(record: CommandRecord): Promise<boolean>;
}
