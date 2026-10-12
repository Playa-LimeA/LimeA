import type { ChatRun } from '../../shared/contracts/chat.ts';

export type RunRecord = ChatRun;
export type RunStatus = RunRecord['status'];

export interface BeginRun {
  sessionId: string;
  runId: string;
  requestKey: string;
  inputMessageId: string;
  outputMessageId: string;
  content: string;
  modelRef?: string;
}

export interface SaveOutput {
  runId: string;
  revision: number;
  content: string;
}

export interface FinishRun extends SaveOutput {
  status: 'completed' | 'cancelled' | 'failed';
  errorCode?: string;
}

/** 返回值只能表示已提交的事实；beginRun 原子处理同会话忙碌和请求去重。 */
export interface RunStore {
  beginRun(input: BeginRun): Promise<RunRecord>;
  saveOutput(input: SaveOutput): Promise<unknown>;
  finishRun(input: FinishRun): Promise<RunRecord>;
}
