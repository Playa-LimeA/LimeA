// 仅供驱动验收的固定操作，不是应用仓储或跨进程 SQL 接口。
export type Operation = 'inspect' | 'validate' | 'append' | 'slow' | 'uncommitted' | 'close';
export interface Request {
  id: number;
  operation: Operation;
  value?: number;
}
export interface Reply {
  id: number;
  value?: unknown;
  error?: string;
}
export type Scenario = 'core' | 'shutdown' | 'responsive' | 'crash' | 'reopen' | 'open-failure';
