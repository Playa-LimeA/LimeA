import type { ReadInput, ReadResult } from '../../shared/contracts/tools/read.ts';
import type { TeamReadDirectory } from './team-read-store.ts';

export interface TeamReadTarget {
  path: string;
  identity: string;
  insideDirectory: boolean;
}

export interface TeamReadFiles {
  resolve(input: string, directory: TeamReadDirectory | null): string;
  directory(path: string): Promise<TeamReadDirectory>;
  inspect(
    path: string,
    directory: TeamReadDirectory | null,
    signal: AbortSignal,
  ): Promise<TeamReadTarget>;
  read(
    input: ReadInput,
    target: TeamReadTarget,
    directory: TeamReadDirectory | null,
    signal: AbortSignal,
  ): Promise<ReadResult>;
}
