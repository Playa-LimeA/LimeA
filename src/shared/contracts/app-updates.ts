import { z } from 'zod';
import type { CharacterMarketSource } from './character-market.ts';

export const appUpdateActionSchema = z.enum([
  'check',
  'download',
  'cancel',
  'install',
  'openRelease',
]);
export type AppUpdateAction = z.infer<typeof appUpdateActionSchema>;

export interface AppUpdateRelease {
  source: CharacterMarketSource;
  version: string;
  releaseDate: string;
  size: number;
  notes: string;
}

export interface AppUpdateSnapshot {
  revision: number;
  currentVersion: string;
  source: CharacterMarketSource | null;
  phase:
    | 'unavailable'
    | 'idle'
    | 'checking'
    | 'current'
    | 'available'
    | 'downloading'
    | 'canceling'
    | 'verifying'
    | 'ready'
    | 'installing'
    | 'error';
  releasePageAvailable: boolean;
  release?: AppUpdateRelease | undefined;
  progress?: { transferred: number; total: number | null } | undefined;
  error?:
    | {
        stage: 'source' | 'check' | 'download' | 'verify' | 'install' | 'openRelease';
        code: 'network' | 'invalid-manifest' | 'integrity' | 'operation-failed';
        source?: CharacterMarketSource;
      }
    | undefined;
  lastInstall?: { status: 'installed' | 'incomplete'; version: string };
}
