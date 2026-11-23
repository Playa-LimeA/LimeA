import type { ModelMessage } from 'ai';
import type { ImageGenerationStore, ImageServiceRecord } from '../ports/image-generation-store.ts';
import type { ImageFiles } from '../ports/image-files.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import {
  generateImageInput,
  generateTextImageInput,
  imageInputWithReferences,
  IMAGE_SERVICE_ID,
  imageConfigSchema,
  imagePreviewRequest,
  type ImageConfig,
  type ImageConfigWrite,
  type ImageModelTestResult,
  type ImagePreviewRequest,
} from '../../shared/contracts/image-generation.ts';
import { attachmentImagePartId } from '../conversations/user-model-content.ts';
import type {
  ImageGenerationProvider,
  ImageModelLookup,
} from '../ports/image-generation-provider.ts';
import { abortable } from '../../shared/abortable.ts';

interface ImageTraceDetail {
  route?: 'GET /models/{id}' | 'POST /images/generations' | 'POST /images/edits';
  outcome?: ImageModelTestResult['outcome'] | 'cancelled' | 'failed';
  status?: number;
  hasRequestId?: boolean;
  bytes?: number;
  width?: number | undefined;
  height?: number | undefined;
  code?: string;
}
const imageFailureCodes = new Set([
  'image-config-changed',
  'image-access-denied',
  'image-key-unavailable',
  'image-reference-missing',
  'image-references-unsupported',
  'image-size-exceeded',
  'image-type-unsupported',
  'image-provider-rejected',
  'image-generation-failed',
  'image-request-interrupted',
]);

export function projectGenerationReferences(
  messages: readonly ModelMessage[],
): readonly ModelMessage[] {
  return messages.map((message) =>
    message.role !== 'user' || typeof message.content === 'string'
      ? message
      : {
          ...message,
          content: message.content.map((part) => {
            const id = attachmentImagePartId(part);
            return id && part.type === 'text'
              ? { ...part, text: part.text + ' Reference for GenerateImage: attachment:' + id }
              : part;
          }),
        },
  );
}
export function createGenerationService(
  store: ImageGenerationStore,
  files: Pick<ImageFiles, 'load' | 'captureBytes'>,
  options: {
    referenceLimit: (
      endpoint: string,
      model: string,
      mode: ImageServiceRecord['references'],
    ) => number;
    generate: ImageGenerationProvider;
    lookupModel: ImageModelLookup;
    fetch: typeof fetch;
    diagnose?: (event: string, detail: Record<string, unknown>) => void;
    resolveCredential: (input: {
      providerId: string;
      endpoint: string;
      ciphertext: string;
    }) => Promise<string | null>;
  },
) {
  let nextLookup = 0;
  function trace(operation: 'generation' | 'lookup', id: string | number | undefined) {
    const started = performance.now();
    let lastPhase = 'prepare';
    return (
      phase: 'prepare' | 'send' | 'headers' | 'bytes' | 'saved' | 'failed' | 'result',
      detail: ImageTraceDetail = {},
    ) => {
      options.diagnose?.('image.' + operation, {
        id,
        phase,
        ...(phase === 'failed' ? { lastPhase } : {}),
        elapsedMs: Math.round(performance.now() - started),
        ...detail,
      });
      lastPhase = phase;
    };
  }
  function view(record: ImageServiceRecord): ImageConfig {
    const { credential, ...rest } = record;
    return {
      ...rest,
      hasKey: !!credential,
      maxReferences: options.referenceLimit(record.endpoint, record.model, record.references),
    };
  }
  return {
    settings: async () => view(await store.getImageService()),
    async testModel(expectedRevision: number): Promise<ImageModelTestResult> {
      const started = performance.now();
      const report = trace('lookup', ++nextLookup);
      report('prepare');
      const signal = AbortSignal.timeout(15_000);
      const lookup = async (): Promise<Omit<ImageModelTestResult, 'elapsedMs'>> => {
        const record = await store.getImageService();
        if (record.revision !== expectedRevision || !record.enabled)
          return { outcome: 'settingsChanged' };
        if (!record.credential) return { outcome: 'keyUnavailable' };
        const apiKey = await options
          .resolveCredential({
            providerId: IMAGE_SERVICE_ID,
            endpoint: record.endpoint,
            ciphertext: record.credential,
          })
          .catch(() => null);
        if (!apiKey) return { outcome: 'keyUnavailable' };
        if ((await store.getImageService()).revision !== expectedRevision)
          return { outcome: 'settingsChanged' };
        signal.throwIfAborted();
        const result = await options.lookupModel({
          endpoint: record.endpoint,
          model: record.model,
          apiKey,
          signal,
          fetch: (url, init) => {
            report('send', { route: 'GET /models/{id}' });
            return options.fetch(url, init);
          },
        });
        return (await store.getImageService()).revision === expectedRevision
          ? result
          : { outcome: 'settingsChanged' };
      };
      const result = await abortable(lookup(), signal).catch(() => ({
        outcome: signal.aborted ? ('timeout' as const) : ('networkError' as const),
      }));
      report('result', result);
      return { ...result, elapsedMs: Math.round(performance.now() - started) };
    },
    save: async (input: ImageConfigWrite, credential?: string) =>
      view(
        await store.saveImageService({
          ...imageConfigSchema.parse(input),
          ...(credential ? { credential } : {}),
        }),
      ),
    async preview(raw: ImagePreviewRequest) {
      const input = imagePreviewRequest.parse(raw);
      const image = await store.resolveGenerationReference({
        ...input,
        reference: 'generated:' + input.executionId,
        preview: true,
      });
      if (!image) throw new FileReadError('image-reference-missing');
      return {
        data: await files.load(image, AbortSignal.timeout(15000)),
        mediaType: image.mediaType,
      };
    },
    async definition(): Promise<ToolDefinition | undefined> {
      const record = await store.getImageService();
      if (!record.enabled || !record.credential) return;
      const { maxReferences } = view(record);
      const schema = maxReferences
        ? imageInputWithReferences(maxReferences)
        : generateTextImageInput;
      const references = maxReferences
        ? 'Use up to ' +
          maxReferences +
          ' references from user attachments or previous successful GenerateImage receipts. Only reference images relevant to the user request.'
        : 'Text to image only. If the request requires using a supplied image, explain the limitation before drawing and ask whether to proceed from text.';
      return {
        name: 'GenerateImage',
        description:
          'Generate one image per call. Respect the requested number; for a set, plan each image and call again as needed. Results appear directly in the conversation gallery. ' +
          references,
        descriptionByLanguage: {
          'zh-CN':
            '每次调用生成一张图片。用户指定张数时遵循数量要求。用户需要一套图片时，按内容规划并逐张调用。图片会直接显示在会话图库。' +
            (maxReferences
              ? `每次最多引用 ${maxReferences} 张用户指定的附件或先前生成成功的图片。使用附件说明或工具结果中的引用标识。`
              : '当前配置仅支持文生图。若用户要求参照图片，先说明限制，取得同意后再按文字绘制。'),
        },
        generationAuthorization: {
          origin: new URL(record.endpoint).origin,
          revision: record.revision,
        },
        effectSource: 'image-generation',
        requiresWriteOutcomeConfirmation: true,
        inputSchema: schema,
        projectModelMessages: maxReferences ? projectGenerationReferences : undefined,
        async execute(raw, scope) {
          const report = trace('generation', scope.executionId);
          let deadline: AbortSignal | undefined;
          report('prepare');
          try {
            const input = generateImageInput.parse(raw);
            const refs = input.referenceImages ?? [];
            if (refs.length > maxReferences || new Set(refs).size !== refs.length)
              throw new FileReadError('image-references-unsupported');
            const { executionId, messageId, sessionId } = scope;
            if (
              !executionId ||
              !messageId ||
              !sessionId ||
              scope.approvedWebOrigin !== new URL(record.endpoint).origin
            )
              throw new FileReadError('image-access-denied');
            const current = await store.getImageService();
            if (!current.enabled || current.revision !== record.revision || !current.credential)
              throw new FileReadError('image-config-changed');
            deadline = AbortSignal.timeout(5 * 60_000);
            const signal = AbortSignal.any([scope.signal, deadline]);
            const images: Uint8Array[] = [];
            let bytes = 0;
            for (const reference of refs) {
              const image = await store.resolveGenerationReference({
                sessionId,
                messageId,
                reference,
              });
              if (!image) throw new FileReadError('image-reference-missing');
              bytes += image.sizeBytes;
              if (bytes > 50 * 1024 * 1024) throw new FileReadError('image-size-exceeded');
              images.push(await files.load(image, signal));
            }
            const apiKey = await options.resolveCredential({
              providerId: IMAGE_SERVICE_ID,
              endpoint: record.endpoint,
              ciphertext: current.credential,
            });
            if (!apiKey) throw new FileReadError('image-key-unavailable');
            let denied = false;
            let responseDetail: string | undefined;
            let sendUnavailable = false;
            try {
              const data = await options.generate({
                endpoint: record.endpoint,
                model: record.model,
                apiKey,
                prompt: input.prompt,
                images,
                signal,
                fetch: options.fetch,
                beforeSend: async () => {
                  signal.throwIfAborted();
                  if (
                    !(await store.beginImageDispatch({ executionId, revision: record.revision }))
                  ) {
                    sendUnavailable = true;
                    throw new FileReadError('image-config-changed');
                  }
                  report('send', {
                    route: images.length ? 'POST /images/edits' : 'POST /images/generations',
                  });
                },
                received: async ({ rejected, status, requestId }) => {
                  report('headers', { status, hasRequestId: Boolean(requestId) });
                  denied = rejected;
                  responseDetail =
                    [
                      status >= 400 ? 'HTTP ' + status : null,
                      requestId ? 'Request ID: ' + requestId : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || undefined;
                  if (rejected || responseDetail)
                    await store.recordImageResponse({
                      executionId,
                      rejected,
                      ...(responseDetail ? { detail: responseDetail } : {}),
                    });
                },
              });
              report('bytes', { bytes: data.byteLength });
              const image = await files.captureBytes(
                data,
                executionId,
                'generated:' + executionId,
                signal,
              );
              report('saved', { width: image.width, height: image.height });
              return { type: 'generated-image', image };
            } catch (error) {
              if (sendUnavailable) throw new FileReadError('image-config-changed');
              const code =
                error instanceof FileReadError
                  ? error.code
                  : denied
                    ? 'image-provider-rejected'
                    : signal.aborted
                      ? 'image-request-interrupted'
                      : 'image-generation-failed';
              throw new FileReadError(
                code,
                [error instanceof FileReadError ? error.code : null, responseDetail]
                  .filter(Boolean)
                  .join(' · ') || undefined,
              );
            }
          } catch (error) {
            const outcome = scope.signal.aborted
              ? 'cancelled'
              : deadline?.aborted
                ? 'timeout'
                : 'failed';
            report('failed', {
              outcome,
              ...(error instanceof FileReadError && imageFailureCodes.has(error.code)
                ? { code: error.code }
                : {}),
            });
            throw error;
          }
        },
      };
    },
  };
}
