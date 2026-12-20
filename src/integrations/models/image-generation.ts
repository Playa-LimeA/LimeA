import type {
  ImageGenerationRequest,
  ImageModelLookup,
} from '../../application/ports/image-generation-provider.ts';
import { createOpenAI } from '@ai-sdk/openai';
import { fileTypeFromBuffer } from 'file-type';
import { z } from 'zod';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { IMAGE_SOURCE_MAX_BYTES } from '../../shared/contracts/image-policy.ts';
import {
  IMAGE_ARK_DEFAULT_ENDPOINT,
  IMAGE_DEFAULT_ENDPOINT,
  IMAGE_MINIMAX_DEFAULT_ENDPOINT,
  IMAGE_XAI_DEFAULT_ENDPOINT,
  type ImageAspectRatio,
  type ImageEditTransport,
  type ImageProtocol,
  type ImageResolution,
  type ImageTraceRoute,
} from '../../shared/contracts/image-generation.ts';

const REJECTED_STATUSES = new Set([400, 401, 402, 403, 404, 405, 413, 415, 422, 429]);

function endpointHostname(endpoint: string): string {
  try {
    return new URL(endpoint).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isOpenAiImageModel(model: string): boolean {
  return /^(?:gpt-image-|chatgpt-image-)/i.test(model);
}

function isMinimaxService(endpoint: string, model: string): boolean {
  const host = endpointHostname(endpoint);
  return (
    host === 'api.minimax.cn' ||
    host === 'api.minimax.io' ||
    host === 'api.minimaxi.com' ||
    /^MiniMax-H3-Image/i.test(model)
  );
}

function isArkSeedreamService(endpoint: string, model: string): boolean {
  const host = endpointHostname(endpoint);
  return (
    host.endsWith('.volces.com') || host.endsWith('.bytepluses.com') || /seedream/i.test(model)
  );
}

function isXaiGrokService(endpoint: string, model: string): boolean {
  const host = endpointHostname(endpoint);
  return host === 'api.x.ai' || /^grok-(?:imagine|2)-image/i.test(model);
}

export function normalizeGeminiModelId(model: string): string | null {
  const trimmed = model.trim();
  const stripped = trimmed.startsWith('models/') ? trimmed.slice('models/'.length) : trimmed;
  if (!stripped || stripped === '.' || stripped === '..' || /[/?#]/.test(stripped)) return null;
  return stripped;
}

export function resolveEditTransport(
  endpoint: string,
  model: string,
  editTransport: ImageEditTransport = 'auto',
): Exclude<ImageEditTransport, 'auto'> {
  if (editTransport !== 'auto') return editTransport;
  if (isArkSeedreamService(endpoint, model)) return 'generations-json';
  if (isXaiGrokService(endpoint, model)) return 'edits-json';
  return 'edits-multipart';
}

export function imageReferenceLimit(
  endpoint: string,
  model: string,
  mode: 'auto' | 'text' | 'images',
  options?: {
    protocol?: ImageProtocol;
    referenceLimit?: number | null;
  },
): number {
  if (mode === 'text') return 0;
  const protocol = options?.protocol ?? 'openai-images';
  const configured = options?.referenceLimit ?? null;

  if (protocol === 'google-gemini') {
    const normalized = normalizeGeminiModelId(model) ?? model;
    const presetLimit = /^gemini-2\.5-flash-image/i.test(normalized) ? 3 : 14;
    return mode === 'images' ? (configured ?? presetLimit) : presetLimit;
  }

  if (endpoint === IMAGE_DEFAULT_ENDPOINT) {
    const known = createOpenAI({ apiKey: 'unused' }).image(model).supportsFileInputs;
    if (known === false) return 0;
    if (known !== true) return mode === 'images' ? (configured ?? 1) : 0;
    const presetLimit =
      model === 'gpt-image-1.5' || model === 'gpt-image-1' || model === 'gpt-image-2' ? 16 : 1;
    return mode === 'images' ? (configured ?? presetLimit) : presetLimit;
  }

  if (endpoint === IMAGE_MINIMAX_DEFAULT_ENDPOINT)
    return mode === 'images' ? (configured ?? 16) : 16;
  if (endpoint === IMAGE_ARK_DEFAULT_ENDPOINT) return mode === 'images' ? (configured ?? 10) : 10;
  if (endpoint === IMAGE_XAI_DEFAULT_ENDPOINT) return mode === 'images' ? (configured ?? 5) : 5;

  return mode === 'images' ? (configured ?? 1) : 0;
}

const SIZE_TABLE: Record<'1K' | '2K' | '4K', Record<Exclude<ImageAspectRatio, 'auto'>, string>> = {
  '1K': {
    '1:1': '1024x1024',
    '16:9': '1344x768',
    '9:16': '768x1344',
    '4:3': '1152x896',
    '3:4': '896x1152',
    '3:2': '1216x832',
    '2:3': '832x1216',
    '21:9': '1536x640',
  },
  '2K': {
    '1:1': '2048x2048',
    '16:9': '2560x1440',
    '9:16': '1440x2560',
    '4:3': '2304x1728',
    '3:4': '1728x2304',
    '3:2': '2496x1664',
    '2:3': '1664x2496',
    '21:9': '3072x1280',
  },
  '4K': {
    '1:1': '4096x4096',
    '16:9': '5120x2880',
    '9:16': '2880x5120',
    '4:3': '4608x3456',
    '3:4': '3456x4608',
    '3:2': '4992x3328',
    '2:3': '3328x4992',
    '21:9': '6144x2560',
  },
};

function resolveOpenAiSize(aspectRatio: Exclude<ImageAspectRatio, 'auto'>): string {
  if (aspectRatio === '1:1') return '1024x1024';
  if (
    aspectRatio === '16:9' ||
    aspectRatio === '4:3' ||
    aspectRatio === '3:2' ||
    aspectRatio === '21:9'
  )
    return '1536x1024';
  return '1024x1536';
}

function buildOpenAiOptionFields(
  endpoint: string,
  model: string,
  aspectRatio?: ImageAspectRatio,
  resolution?: ImageResolution,
): Record<string, string> {
  const ratio = aspectRatio && aspectRatio !== 'auto' ? aspectRatio : undefined;
  const res = resolution && resolution !== 'auto' ? resolution : undefined;
  if (!ratio && !res) return {};

  if (isMinimaxService(endpoint, model)) {
    return {
      ...(ratio ? { aspect_ratio: ratio } : {}),
      ...(res ? { area: res } : {}),
    };
  }

  if (isXaiGrokService(endpoint, model)) {
    return {
      ...(ratio ? { aspect_ratio: ratio } : {}),
      ...(res ? { resolution: res === '4K' ? '2k' : res.toLowerCase() } : {}),
    };
  }

  if (isArkSeedreamService(endpoint, model)) {
    const cappedRes = res === '4K' && /seedream-(?:5-5|5-0-pro)/i.test(model) ? '2K' : res;
    if (!ratio && cappedRes) return { size: cappedRes };
    if (ratio) return { size: SIZE_TABLE[cappedRes ?? '2K'][ratio] };
    return {};
  }

  if (isOpenAiImageModel(model)) {
    return ratio ? { size: resolveOpenAiSize(ratio) } : {};
  }

  return ratio ? { size: SIZE_TABLE['1K'][ratio] } : {};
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

function sanitizeRequestId(value: unknown, apiKey: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  return /^[a-z\d._:-]{1,128}$/i.test(value) && !value.includes(apiKey) ? value : undefined;
}

async function detectReferenceMedia(bytes: Uint8Array): Promise<{ mime: string; ext: string }> {
  const detected = await fileTypeFromBuffer(bytes).catch(() => undefined);
  if (detected?.mime.startsWith('image/')) return { mime: detected.mime, ext: detected.ext };
  return { mime: 'image/png', ext: 'png' };
}

function toDataUri(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

const openAiModelMetadata = z.object({
  id: z.string().optional(),
  object: z.string().optional(),
  error: z.object({ code: z.string().nullish() }).nullish(),
});

const geminiModelMetadata = z.object({
  name: z.string().optional(),
  error: z.object({ status: z.string().nullish() }).nullish(),
});

export const lookupImageModel: ImageModelLookup = async ({
  protocol = 'openai-images',
  endpoint,
  model,
  apiKey,
  signal,
  fetch,
}) => {
  if (protocol === 'google-gemini') {
    const id = normalizeGeminiModelId(model);
    if (!id) return { outcome: 'lookupUnavailable' };
    signal.throwIfAborted();
    const response = await fetch(endpoint + '/models/' + encodeURIComponent(id), {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey, Accept: 'application/json' },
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
    const body = geminiModelMetadata.safeParse(json).data;
    signal.throwIfAborted();
    if (status === 404) {
      return {
        outcome: body?.error?.status === 'NOT_FOUND' ? 'modelUnavailable' : 'lookupUnavailable',
        status,
      };
    }
    if (status === 429) {
      return {
        outcome: body?.error?.status === 'RESOURCE_EXHAUSTED' ? 'quotaExceeded' : 'rateLimited',
        status,
      };
    }
    return {
      outcome: body?.name === 'models/' + id || body?.name === id ? 'visible' : 'invalidResponse',
      status,
    };
  }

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
  const body = openAiModelMetadata.safeParse(json).data;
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

const openAiImageResponseSchema = z.object({
  data: z.array(z.object({ b64_json: z.string().min(1) })),
  request_id: z.string().optional(),
});

const geminiInlineDataSchema = z.object({
  mimeType: z.string().optional(),
  data: z.string().min(1),
});

const geminiImageResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  inlineData: geminiInlineDataSchema.optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  responseId: z.string().optional(),
});

async function sendBoundedJsonRequest(
  options: ImageGenerationRequest,
  request: {
    url: string;
    route: ImageTraceRoute;
    headers: Record<string, string>;
    body: string | FormData;
  },
): Promise<{ status: number; ok: boolean; json: unknown; headerRequestId?: string }> {
  let exceeded = false;
  options.signal.throwIfAborted();
  await options.beforeSend(request.route);
  const response = await options.fetch(request.url, {
    method: 'POST',
    headers: request.headers,
    body: request.body,
    redirect: 'error',
    credentials: 'omit',
    signal: options.signal,
  });
  const headerRequestId = sanitizeRequestId(response.headers.get('x-request-id'), options.apiKey);
  await options.received({
    rejected: REJECTED_STATUSES.has(response.status),
    status: response.status,
    ...(headerRequestId ? { requestId: headerRequestId } : {}),
  });
  const maxEncodedBytes = Math.ceil(IMAGE_SOURCE_MAX_BYTES / 3) * 4 + 256 * 1024;
  const bounded = boundedResponse(response, maxEncodedBytes, () => {
    exceeded = true;
  });
  let json: unknown;
  try {
    json = await bounded.json();
  } catch (error) {
    if (exceeded) throw new FileReadError('image-size-exceeded');
    if (!response.ok) throw new Error('image-http-' + response.status, { cause: error });
    throw error;
  }
  if (!headerRequestId && json && typeof json === 'object') {
    const record = json as Record<string, unknown>;
    const bodyRequestId = sanitizeRequestId(record.request_id ?? record.responseId, options.apiKey);
    if (bodyRequestId) await options.recordRequestId?.(bodyRequestId);
  }
  return {
    status: response.status,
    ok: response.ok,
    json,
    ...(headerRequestId ? { headerRequestId } : {}),
  };
}

async function generateOpenAiCompatibleImage(options: ImageGenerationRequest): Promise<Uint8Array> {
  const optionFields = buildOpenAiOptionFields(
    options.endpoint,
    options.model,
    options.aspectRatio,
    options.resolution,
  );
  const includeResponseFormat = !isOpenAiImageModel(options.model);
  let url: string;
  let route: ImageTraceRoute;
  let headers: Record<string, string> = {
    Authorization: 'Bearer ' + options.apiKey,
    Accept: 'application/json',
  };
  let body: string | FormData;

  if (options.images.length === 0) {
    url = options.endpoint + '/images/generations';
    route = 'POST /images/generations';
    headers = { ...headers, 'Content-Type': 'application/json' };
    body = JSON.stringify({
      model: options.model,
      prompt: options.prompt,
      n: 1,
      ...optionFields,
      ...(includeResponseFormat ? { response_format: 'b64_json' } : {}),
    });
  } else {
    const transport = resolveEditTransport(options.endpoint, options.model, options.editTransport);
    const mediaList = await Promise.all(
      options.images.map(async (bytes) => ({ bytes, ...(await detectReferenceMedia(bytes)) })),
    );
    if (transport === 'edits-multipart') {
      url = options.endpoint + '/images/edits';
      route = 'POST /images/edits';
      const form = new FormData();
      form.append('model', options.model);
      form.append('prompt', options.prompt);
      form.append('n', '1');
      if (includeResponseFormat) form.append('response_format', 'b64_json');
      for (const [key, value] of Object.entries(optionFields)) form.append(key, value);
      const imageKey = mediaList.length === 1 ? 'image' : 'image[]';
      for (const [index, item] of mediaList.entries()) {
        form.append(
          imageKey,
          new Blob([Buffer.from(item.bytes)], { type: item.mime }),
          `image-${index}.${item.ext}`,
        );
      }
      body = form;
    } else if (transport === 'edits-json') {
      url = options.endpoint + '/images/edits';
      route = 'POST /images/edits';
      headers = { ...headers, 'Content-Type': 'application/json' };
      const uris = mediaList.map((item) => toDataUri(item.bytes, item.mime));
      const referencePayload = isMinimaxService(options.endpoint, options.model)
        ? { images: uris.map((image_url) => ({ image_url })) }
        : uris.length === 1
          ? { image: { type: 'image_url', url: uris[0] } }
          : { images: uris.map((url) => ({ type: 'image_url', url })) };
      body = JSON.stringify({
        model: options.model,
        prompt: options.prompt,
        n: 1,
        ...referencePayload,
        ...optionFields,
        ...(includeResponseFormat ? { response_format: 'b64_json' } : {}),
      });
    } else {
      url = options.endpoint + '/images/generations';
      route = 'POST /images/generations';
      headers = { ...headers, 'Content-Type': 'application/json' };
      const uris = mediaList.map((item) => toDataUri(item.bytes, item.mime));
      body = JSON.stringify({
        model: options.model,
        prompt: options.prompt,
        n: 1,
        image: uris.length === 1 ? uris[0] : uris,
        ...optionFields,
        ...(includeResponseFormat ? { response_format: 'b64_json' } : {}),
      });
    }
  }

  const response = await sendBoundedJsonRequest(options, { url, route, headers, body });
  if (!response.ok) throw new Error('image-http-' + response.status);
  const parsed = openAiImageResponseSchema.safeParse(response.json);
  const first = parsed.success ? parsed.data.data[0] : undefined;
  if (!parsed.success || parsed.data.data.length !== 1 || !first)
    throw new Error('image-invalid-result');
  const bytes = Uint8Array.from(Buffer.from(first.b64_json, 'base64'));
  if (bytes.byteLength === 0) throw new Error('image-invalid-result');
  return bytes;
}

async function generateGeminiImage(options: ImageGenerationRequest): Promise<Uint8Array> {
  const modelId = normalizeGeminiModelId(options.model);
  if (!modelId) throw new Error('image-invalid-model');
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
    { text: options.prompt },
  ];
  for (const image of options.images) {
    const { mime } = await detectReferenceMedia(image);
    parts.push({
      inlineData: {
        mimeType: mime,
        data: Buffer.from(image).toString('base64'),
      },
    });
  }
  const imageConfig: Record<string, string> = {};
  if (options.aspectRatio && options.aspectRatio !== 'auto')
    imageConfig.aspectRatio = options.aspectRatio;
  if (options.resolution && options.resolution !== 'auto')
    imageConfig.imageSize = options.resolution;

  const url = options.endpoint + '/models/' + encodeURIComponent(modelId) + ':generateContent';
  const response = await sendBoundedJsonRequest(options, {
    url,
    route: 'POST /models/{id}:generateContent',
    headers: {
      'x-goog-api-key': options.apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
      },
    }),
  });
  if (!response.ok) throw new Error('image-http-' + response.status);
  const parsed = geminiImageResponseSchema.safeParse(response.json);
  if (!parsed.success) throw new Error('image-invalid-result');
  for (const candidate of parsed.data.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const inline = part.inlineData;
      if (!inline) continue;
      if (inline.mimeType && !inline.mimeType.startsWith('image/')) continue;
      const bytes = Uint8Array.from(Buffer.from(inline.data, 'base64'));
      if (bytes.byteLength > 0) return bytes;
    }
  }
  throw new Error('image-invalid-result');
}

export async function generateServiceImage(options: ImageGenerationRequest): Promise<Uint8Array> {
  return (options.protocol ?? 'openai-images') === 'google-gemini'
    ? generateGeminiImage(options)
    : generateOpenAiCompatibleImage(options);
}
