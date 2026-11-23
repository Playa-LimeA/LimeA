import type {
  ImageGenerationRequest,
  ImageModelLookup,
} from '../../application/ports/image-generation-provider.ts';
import { createOpenAI } from '@ai-sdk/openai';
import { generateImage } from 'ai';
import { z } from 'zod';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { IMAGE_SOURCE_MAX_BYTES } from '../../shared/contracts/image-policy.ts';
import { IMAGE_DEFAULT_ENDPOINT } from '../../shared/contracts/image-generation.ts';

export function imageReferenceLimit(
  endpoint: string,
  model: string,
  mode: 'auto' | 'text' | 'images',
) {
  if (mode === 'text') return 0;
  if (endpoint !== IMAGE_DEFAULT_ENDPOINT) return mode === 'images' ? 1 : 0;
  const known = createOpenAI({ apiKey: 'unused' }).image(model).supportsFileInputs;
  if (known === false) return 0;
  if (known !== true) return mode === 'images' ? 1 : 0;
  return model === 'gpt-image-1.5' || model === 'gpt-image-1' ? 16 : 1;
}

// Limit the response before buffering JSON or encoded image data.
function boundedResponse(response: Response, max: number, onExceeded?: () => void) {
  const reader = response.body?.getReader();
  if (!reader) return response;
  let size = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      size += value.byteLength;
      if (size > max) {
        onExceeded?.();
        controller.error(new FileReadError('image-size-exceeded'));
        await reader.cancel();
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
const modelMetadata = z.object({
  id: z.string().optional(),
  object: z.string().optional(),
  error: z.object({ code: z.string().nullish() }).nullish(),
});

export const lookupImageModel: ImageModelLookup = async ({
  endpoint,
  model,
  apiKey,
  signal,
  fetch,
}) => {
  if (model === '.' || model === '..') return { outcome: 'lookupUnavailable' };
  signal.throwIfAborted();
  const response = await fetch(endpoint + '/models/' + encodeURIComponent(model), {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal,
  });
  const status = response.status;
  if (status !== 200 && status !== 404 && status !== 429) {
    void response.body?.cancel().catch(() => {});
    if (status === 401) return { outcome: 'unauthorized', status };
    if (status === 403) return { outcome: 'forbidden', status };
    if (status === 405 || status === 501) return { outcome: 'lookupUnavailable', status };
    return { outcome: 'serviceError', status };
  }
  const json = await boundedResponse(response, 64 * 1024)
    .json()
    .catch(() => null);
  const body = modelMetadata.safeParse(json).data;
  signal.throwIfAborted();
  if (status === 404) {
    return {
      outcome: body?.error?.code === 'model_not_found' ? 'modelUnavailable' : 'lookupUnavailable',
      status,
    };
  }
  if (status === 429) {
    return {
      outcome: body?.error?.code === 'insufficient_quota' ? 'quotaExceeded' : 'rateLimited',
      status,
    };
  }
  return {
    outcome: body?.id === model && body?.object === 'model' ? 'visible' : 'invalidResponse',
    status,
  };
};
export async function generateServiceImage(options: ImageGenerationRequest) {
  let exceeded = false;
  const provider = createOpenAI({
    baseURL: options.endpoint,
    apiKey: options.apiKey,
    fetch: async (url, init) => {
      options.signal.throwIfAborted();
      await options.beforeSend();
      const response = await options.fetch(url, {
        ...init,
        redirect: 'error',
        credentials: 'omit',
      });
      const receipt = response.headers.get('x-request-id');
      const requestId =
        receipt && /^[a-z\d._:-]{1,128}$/i.test(receipt) && !receipt.includes(options.apiKey)
          ? receipt
          : undefined;
      await options.received({
        rejected: [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(response.status),
        status: response.status,
        ...(requestId ? { requestId } : {}),
      });
      return boundedResponse(
        response,
        Math.ceil(IMAGE_SOURCE_MAX_BYTES / 3) * 4 + 128 * 1024,
        () => {
          exceeded = true;
        },
      );
    },
  });
  try {
    const result = await generateImage({
      model: provider.image(options.model),
      prompt: options.images.length
        ? { text: options.prompt, images: options.images }
        : options.prompt,
      n: 1,
      maxRetries: 0,
      abortSignal: options.signal,
    });
    if (result.images.length !== 1) throw new Error('image-invalid-result');
    return result.image.uint8Array;
  } catch (error) {
    if (exceeded) throw new FileReadError('image-size-exceeded');
    throw error;
  }
}
