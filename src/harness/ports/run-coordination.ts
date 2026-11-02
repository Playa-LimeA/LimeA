import type { ModelMessage } from 'ai';
import type { RunRecord } from './run-store.ts';
export interface HistoricalRunObservation {
  beforePartOrdinal: number | null;
  message: ModelMessage;
}
export interface RunCoordination {
  started(run: RunRecord, signal: AbortSignal): Promise<void>;
  permits(run: RunRecord, toolName: string): boolean;
  context?(run: RunRecord): Promise<ModelMessage[]>;
  beforeStep(run: RunRecord, stepId: string, beforePartOrdinal?: number): Promise<ModelMessage[]>;
  afterStep(run: RunRecord, stepId: string): Promise<void>;
  beforeComplete(run: RunRecord, signal: AbortSignal): Promise<boolean>;
  finishing(run: RunRecord): Promise<void>;
}
