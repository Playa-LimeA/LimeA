import type { ImageOutputTarget } from '../../shared/contracts/image-generation.ts';

export interface ImageOutputFiles {
  plan(root: string, executionId: string, outputPath?: string): Promise<ImageOutputTarget>;
  checkDestination(target: ImageOutputTarget): Promise<void>;
  stage(executionId: string, bytes: Uint8Array, signal: AbortSignal): Promise<void>;
  hasSource(executionId: string): Promise<boolean>;
  prepare(
    executionId: string,
    sourceDigest: string,
    target: ImageOutputTarget,
    signal: AbortSignal,
  ): Promise<{
    bytes: Uint8Array;
    digest: string;
  }>;
  write(target: ImageOutputTarget, bytes: Uint8Array, signal: AbortSignal): Promise<void>;
  matches(target: ImageOutputTarget, digest: string, signal: AbortSignal): Promise<boolean>;
  discard(executionId: string): Promise<void>;
  prune(retained: (executionId: string) => Promise<boolean>): Promise<void>;
}
