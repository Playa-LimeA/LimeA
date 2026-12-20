import type {
  ImageAspectRatio,
  ImageEditTransport,
  ImageModelTestResult,
  ImageProtocol,
  ImageResolution,
  ImageTraceRoute,
} from '../../shared/contracts/image-generation.ts';

/** 调用一次图片服务。供应商适配器在真正发送前取得许可，收到响应头时记录可核对的事实。 */
export interface ImageGenerationRequest {
  protocol?: ImageProtocol;
  endpoint: string;
  model: string;
  apiKey: string;
  prompt: string;
  images: Uint8Array[];
  editTransport?: ImageEditTransport;
  resolution?: ImageResolution;
  aspectRatio?: ImageAspectRatio;
  signal: AbortSignal;
  fetch: typeof fetch;
  beforeSend(route?: ImageTraceRoute): Promise<void>;
  received(input: { rejected: boolean; status: number; requestId?: string }): Promise<void>;
  recordRequestId?(requestId: string): Promise<void>;
}
export type ImageGenerationProvider = (request: ImageGenerationRequest) => Promise<Uint8Array>;

export type ImageModelLookup = (
  request: Pick<
    ImageGenerationRequest,
    'protocol' | 'endpoint' | 'model' | 'apiKey' | 'signal' | 'fetch'
  >,
) => Promise<Omit<ImageModelTestResult, 'elapsedMs'>>;
