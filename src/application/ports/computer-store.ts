export type ActionStatus =
  'pending' | 'not-sent' | 'responded' | 'completed' | 'unknown' | 'resolved';
export interface ComputerStore {
  beginComputerAction(id: string): Promise<boolean>;
  recordComputerReply(
    id: string,
    outcome: 'responded' | 'not-sent' | 'unknown',
    review: boolean,
  ): Promise<void>;
  computerActionStatus(id: string): Promise<ActionStatus | null>;
  pendingComputerAction(): Promise<{ id: string; action: string; at: number } | null>;
  resolveComputerAction(id: string, effective: boolean): Promise<void>;
}
