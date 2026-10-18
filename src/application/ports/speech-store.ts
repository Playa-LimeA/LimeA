import type { SpeechState, SpeechTask, SpeechCacheEntry } from '../../shared/contracts/speech.ts';
import type { z } from 'zod';
import type {
  SpeechVoiceCatalog,
  replaceSpeechVoicesSchema,
} from '../../shared/contracts/speech-voices.ts';
export interface SpeechStore {
  getSpeechVoiceCatalog(input: {
    providerId: string;
    credentialScope: string;
  }): Promise<SpeechVoiceCatalog>;
  replaceSpeechVoices(input: z.infer<typeof replaceSpeechVoicesSchema>): Promise<void>;
  getSpeechState(): Promise<SpeechState>;
  saveSpeechState(input: { expectedRevision: number; state: SpeechState }): Promise<SpeechState>;
  prepareSpeechTask(task: SpeechTask): Promise<void>;
  finishSpeechTask(input: {
    requestId: string;
    status: SpeechTask['status'];
    result: string | null;
  }): Promise<void>;
  getSpeechTask(requestId: string): Promise<SpeechTask | null>;
  recoverSpeechTasks(): Promise<void>;
  listSpeechCache(): Promise<SpeechCacheEntry[]>;
  saveSpeechCache(entry: SpeechCacheEntry): Promise<void>;
  removeSpeechCache(cacheKey: string): Promise<void>;
}
