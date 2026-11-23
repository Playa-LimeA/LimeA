import type { ImageModelTestResult } from '../../shared/contracts/image-generation.ts';

/** 调用一次图片服务。供应商适配器在真正发送前取得许可，收到响应头时记录可核对的事实。 */
export interface ImageGenerationRequest {
  endpoint: string;
  model: string;
  apiKey: string;
  prompt: string;
  images: Uint8Array[];
  signal: AbortSignal;
  fetch: typeof fetch;
  beforeSend(): Promise<void>;
  received(input: { rejected: boolean; status: number; requestId?: string }): Promise<void>;
}
export type ImageGenerationProvider = (request: ImageGenerationRequest) => Promise<Uint8Array>;

export type ImageModelLookup = (
  request: Pick<ImageGenerationRequest, 'endpoint' | 'model' | 'apiKey' | 'signal' | 'fetch'>,
) => Promise<Omit<ImageModelTestResult, 'elapsedMs'>>;
