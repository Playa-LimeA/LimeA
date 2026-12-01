import type { SpeechLibrary } from '../../shared/contracts/speech-channels.ts';
import type { SpeechState, SpeechTask, SpeechCacheEntry } from '../../shared/contracts/speech.ts';
import type { z } from 'zod';
import type {
  SpeechVoiceCatalog,
  replaceSpeechVoicesSchema,
} from '../../shared/contracts/speech-voices.ts';
export interface SpeechFileReference {
  reference: string;
  providerId: string;
  path: string;
  bytes: number;
  modifiedAt: number;
}
export interface SpeechReferenceAudio {
  reference: string;
  profileId: string;
  format: 'mp3' | 'wav';
  audio: Uint8Array;
}
export type SpeechReferenceAudioReader = (
  path: string,
  signal: AbortSignal,
) => Promise<Pick<SpeechReferenceAudio, 'format' | 'audio'>>;
export interface SpeechStore {
  saveSpeechFile(input: SpeechFileReference): Promise<void>;
  getSpeechFile(reference: string): Promise<SpeechFileReference | null>;
  getSpeechReferenceAudio(
    reference: string,
    profileId: string,
  ): Promise<Pick<SpeechReferenceAudio, 'format' | 'audio'> | null>;
  pruneSpeechReferenceAudio(): Promise<void>;
  getSpeechLibrary(): Promise<SpeechLibrary | null>;
  saveSpeechLibrary(input: {
    expectedRevision: number;
    state: SpeechLibrary;
    referenceAudio?: SpeechReferenceAudio;
  }): Promise<SpeechLibrary>;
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
