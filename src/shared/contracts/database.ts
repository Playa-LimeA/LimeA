export type DatabasePhase =
  | 'opening'
  | 'waiting-for-lock'
  | 'checking'
  | 'backing-up'
  | 'migrating'
  | 'committing'
  | 'recovering'
  | 'ready'
  | 'failed';
export interface DatabaseProgress {
  phase: DatabasePhase;
  total: number;
  executed: number;
  committed: number;
  migrationId?: string;
  recoveredRuns?: number;
}
export interface StorageFailure {
  code: string;
  message: string;
  stage?: DatabasePhase;
  migrationId?: string;
  secondaryErrors?: string[];
}
