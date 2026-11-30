import type {
  TownEventSettingsState,
  UpdateTownEventSettingsInput,
} from '../../shared/contracts/town-events.ts';

export type TownEventPolishJobState =
  'claimed' | 'polished' | 'fallback' | 'no-model' | 'skip' | 'failed' | 'unknown';

export interface TownEventParticipantProfile {
  characterId: string;
  name: string;
  description: string;
  cardRevision: number;
  system: string;
  soul: string;
  voiceExamples: string;
}

export interface TownEventResident {
  characterId: string;
  residentGeneration: number;
}

export type StartTownEventPolishResult =
  'started' | 'disabled' | 'quota-exceeded' | 'invalid-resident';

export type ClaimTownEventPolishResult =
  | {
      status: 'claimed';
      jobId: string;
      revision: number;
      participants: TownEventParticipantProfile[];
    }
  | {
      status: 'existing';
      state: TownEventPolishJobState;
      polishedText: string | null;
    }
  | {
      status: 'disabled' | 'quota-exceeded' | 'invalid-resident';
    };

export interface TownEventsStore {
  getTownEventSettings(): Promise<TownEventSettingsState>;
  updateTownEventSettings(input: UpdateTownEventSettingsInput): Promise<TownEventSettingsState>;
  claimTownEventPolish(input: {
    eventKey: string;
    pluginDigest: string;
    participants: readonly TownEventResident[];
    localDay: string;
    now: number;
  }): Promise<ClaimTownEventPolishResult>;
  startTownEventPolishJob(input: {
    jobId: string;
    localDay: string;
  }): Promise<StartTownEventPolishResult>;
  settleTownEventPolishJob(input: {
    jobId: string;
    state: Exclude<TownEventPolishJobState, 'claimed'>;
    polishedText?: string | null;
  }): Promise<boolean>;
  skipClaimedTownEventPolishJobs(input?: { characterId?: string }): Promise<number>;
  recoverTownEventPolishJobs(): Promise<number>;
}

export type SyncTownEventsStore = {
  [K in keyof TownEventsStore]: (
    ...args: Parameters<TownEventsStore[K]>
  ) => Awaited<ReturnType<TownEventsStore[K]>>;
};
