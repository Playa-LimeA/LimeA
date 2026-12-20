import type {
  ImageConfigWrite,
  ImageConfigWriteInput,
  ImageOutputRequest,
  ImageOutputTarget,
} from '../../shared/contracts/image-generation.ts';
import type { ImageReadResult } from '../../shared/contracts/tools/image-read.ts';
export type ImageServiceRecord = Omit<ImageConfigWrite, 'expectedRevision'> & {
  revision: number;
  credential: string | null;
};
export interface ImageOutputRecord {
  target: ImageOutputTarget;
  sourceDigest: string;
  outputDigest?: string;
  status: 'ready' | 'writing' | 'saved' | 'failed' | 'unknown';
  errorCode?: string;
}
export interface ImageOutputStore {
  stageImageOutput(input: {
    executionId: string;
    target: ImageOutputTarget;
    image: ImageReadResult;
    sourceDigest: string;
  }): Promise<boolean>;
  readImageOutput(input: ImageOutputRequest): Promise<ImageOutputRecord | null>;
  claimImageOutput(executionId: string, status: 'ready' | 'failed' | 'unknown'): Promise<boolean>;
  setImageOutputDigest(executionId: string, digest: string): Promise<boolean>;
  finishImageOutput(input: {
    executionId: string;
    from: 'ready' | 'writing' | 'unknown';
    status: 'saved' | 'failed' | 'unknown';
    errorCode?: string;
  }): Promise<boolean>;
  imageOutputSourceRetained(executionId: string): Promise<boolean>;
}
export interface ImageGenerationStore {
  getImageService(): Promise<ImageServiceRecord>;
  saveImageService(
    input: ImageConfigWriteInput & { credential?: string },
  ): Promise<ImageServiceRecord>;
  beginImageDispatch(input: { executionId: string; revision: number }): Promise<boolean>;
  recordImageResponse(input: {
    executionId: string;
    rejected: boolean;
    detail?: string;
  }): Promise<void>;
  getImageDispatchStatus(executionId: string): Promise<'pending' | 'failed' | 'completed' | null>;
  resolveGenerationReference(input: {
    sessionId: string;
    messageId: string;
    reference: string;
    preview?: 'gallery' | 'message';
  }): Promise<ImageReadResult | null>;
}
