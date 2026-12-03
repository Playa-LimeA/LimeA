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
  beforeStep(
    run: RunRecord,
    stepId: string,
    beforePartOrdinal?: number,
    captureHumanSteers?: (contents: readonly string[]) => void,
  ): Promise<ModelMessage[]>;
  /** 本步请求即将发出；在此之前固定的用户输入从此不可退回。 */
  requestStarting?(run: RunRecord, stepId: string): Promise<void>;
  afterStep(run: RunRecord, stepId: string): Promise<void>;
  beforeComplete(run: RunRecord, signal: AbortSignal): Promise<boolean>;
  finishing(run: RunRecord): Promise<void>;
}
