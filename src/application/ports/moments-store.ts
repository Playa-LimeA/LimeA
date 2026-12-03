import type { CharacterRuntime } from '../../shared/contracts/character-library.ts';
import type {
  Actor,
  CircleAction,
  MomentPost,
  MomentsRequest,
  MomentsState,
} from '../../shared/contracts/moments.ts';

export interface MomentJob {
  id: string;
  action: CircleAction;
  actor: Actor;
  description: string;
  runtime: CharacterRuntime;
  cardRevision: number;
  memories: string[];
  target: MomentPost | null;
  replyTo?: string;
  contextPosts: { author: Actor; text: string }[];
}

export interface MomentsStore {
  momentsRequest(request: MomentsRequest): Promise<MomentsState>;
  claimMomentAction(input: { now: number; random?: number }): Promise<MomentJob | null>;
  validateMomentAction(input: { id: string }): Promise<boolean>;
  beginMomentInvocation(input: {
    id: string;
    now: number;
  }): Promise<'ready' | 'stale' | 'daily-cap'>;
  settleMomentAction(input: {
    id: string;
    outcome: 'publish' | 'skip' | 'interrupted' | 'not-sent' | 'no-model' | 'failed' | 'unknown';
    text?: string;
    errorCode?: 'daily-cap';
  }): Promise<void>;
  recoverMomentActions(input: { now: number }): Promise<void>;
}

export type SyncMomentsStore = {
  [K in keyof MomentsStore]: (
    ...args: Parameters<MomentsStore[K]>
  ) => Awaited<ReturnType<MomentsStore[K]>>;
};
