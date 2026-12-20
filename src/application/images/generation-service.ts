import type { ModelMessage } from 'ai';
import type { ImageGenerationStore, ImageServiceRecord } from '../ports/image-generation-store.ts';
import type { ImageFiles } from '../ports/image-files.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import {
  generateImageInput,
  generateTextImageInput,
  imageInputWithCharacterReferences,
  imageInputWithReferences,
  IMAGE_SERVICE_ID,
  imageConfigSchema,
  imageOutputRequest,
  imagePreviewRequest,
  type ImageConfig,
  type ImageConfigWrite,
  type ImageConfigWriteInput,
  type ImageModelTestResult,
  type ImagePreviewRequest,
  type ImageOutputRequest,
  type ImageTraceRoute,
} from '../../shared/contracts/image-generation.ts';
import type { CharacterReference } from '../../shared/contracts/character-library.ts';
import { attachmentImagePartId } from '../conversations/user-model-content.ts';
import type {
  ImageGenerationProvider,
  ImageModelLookup,
} from '../ports/image-generation-provider.ts';
import { abortable } from '../../shared/abortable.ts';
import type { createImageOutputService } from './image-output-service.ts';

interface ImageTraceDetail {
  route?: ImageTraceRoute;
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
const MAX_REFERENCE_BYTES = 50 * 1024 * 1024;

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
    characterReferences: {
      forRun: (runId: string) => Promise<CharacterReference | null>;
      load: (reference: CharacterReference, limit: number) => Promise<Uint8Array[]>;
    };
    referenceLimit: (
      endpoint: string,
      model: string,
      mode: ImageServiceRecord['references'],
      options?: {
        protocol?: ImageServiceRecord['protocol'];
        referenceLimit?: ImageServiceRecord['referenceLimit'];
      },
    ) => number;
    imageOutput?: ReturnType<typeof createImageOutputService>;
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
      maxReferences: options.referenceLimit(record.endpoint, record.model, record.references, {
        protocol: record.protocol,
        referenceLimit: record.referenceLimit,
      }),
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
          protocol: record.protocol,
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
    save: async (input: ImageConfigWriteInput | ImageConfigWrite, credential?: string) =>
      view(
        await store.saveImageService({
          ...imageConfigSchema.parse(input),
          ...(credential ? { credential } : {}),
        }),
      ),
    async preview(raw: ImagePreviewRequest) {
      const { sessionId, messageId, executionId, reference } = imagePreviewRequest.parse(raw);
      const image = await store.resolveGenerationReference({
        sessionId,
        messageId,
        reference: 'generated:' + executionId,
        preview: reference ?? 'gallery',
      });
      if (!image) throw new FileReadError('image-reference-missing');
      const output = !reference
        ? await options.imageOutput
            ?.status({ sessionId, messageId, executionId })
            .catch(() => undefined)
        : undefined;
      return {
        data: await files.load(image, AbortSignal.timeout(15000)),
        mediaType: image.mediaType,
        ...(output ? { output } : {}),
      };
    },
    async retryOutput(raw: ImageOutputRequest) {
      if (!options.imageOutput) throw new FileReadError('file-write-path-denied');
      return options.imageOutput.retry(imageOutputRequest.parse(raw));
    },
    async definition(runId: string): Promise<ToolDefinition | undefined> {
      const record = await store.getImageService();
      if (!record.enabled || !record.credential) return;
      const { maxReferences } = view(record);
      const character = await options.characterReferences.forRun(runId);
      const hasCharacterReferences = maxReferences > 0 && character !== null;
      const schema = hasCharacterReferences
        ? imageInputWithCharacterReferences(maxReferences)
        : maxReferences
          ? imageInputWithReferences(maxReferences)
          : generateTextImageInput;
      const references = maxReferences
        ? 'Use up to ' +
          maxReferences +
          ' references from user attachments or previous successful GenerateImage receipts. Only reference images relevant to the user request.'
        : 'Text to image only. If the request requires a reference image, including a saved character image, explain the limitation before drawing and ask whether to proceed from text.';
      return {
        name: 'GenerateImage',
        description:
          'Generate one image per call. Respect the requested number; for a set, plan each image and call again as needed. Set aspectRatio only when the user requests a specific framing or orientation (such as 16:9, 9:16, 1:1, 4:3, 3:4, 3:2, 2:3, or 21:9); otherwise omit it. New images appear automatically in the reply gallery. Reply in text without adding image references for those new images. With a workspace, images are saved under images/ by default. For a requested filename, set outputPath to a workspace-relative path with an existing parent folder. Mention the path only if the user asks for it or specifies a save location, and only after saving is confirmed. If saving fails after generation, tell the user the image is available in the gallery. The gallery can retry saving while the original is available. ' +
          references +
          (hasCharacterReferences
            ? ' This conversation has saved reference images for its bound character. When the user asks to draw that character (including a self-portrait), set useCharacterReferences to true unless the user specifies a different reference or asks to draw without references. Reference images specified by the user take priority. For any other subject, omit useCharacterReferences. If the requested reference cannot be used, report the issue before trying a different approach.'
            : character
              ? ' This conversation has saved character references. When asked to draw that character, explain that the current service cannot use them and ask whether to proceed from text, unless the user already asked to draw without references.'
              : ''),
        descriptionByLanguage: {
          'zh-CN':
            '每次调用生成一张图片。用户指定张数时遵循数量要求。用户需要一套图片时，按内容规划并逐张调用。仅在用户明确要求画面比例或横竖构图时设置 aspectRatio（如 16:9、9:16、1:1、4:3、3:4、3:2、2:3、21:9），否则省略。本轮新图自动出现在回复的图库中。正文直接回复，无需引用本轮的新图。有工作区时默认保存到 images/。用户指定文件名时，用 outputPath 传入父目录已存在的工作区相对路径。用户询问路径或指定保存位置时，在确认保存成功后告知路径。出图后保存失败时，告诉用户仍可在图库查看。原图仍在时，可以在图库重试保存。' +
            (maxReferences
              ? `每次最多引用 ${maxReferences} 张用户指定的附件或先前生成成功的图片。使用附件说明或工具结果中的引用标识。`
              : '当前配置仅支持文生图。若用户要求使用参考图，包括角色设定图，先说明限制，取得同意后再按文字绘制。') +
            (hasCharacterReferences
              ? ' 当前会话绑定的角色已保存设定图。用户要求画该角色（包括让你画自己）时，将 useCharacterReferences 设为 true。用户指定其他参考图时优先使用指定图。用户要求不用参考图或要画其他主体时，省略该参数。若请求的参考图无法使用，先说明原因再尝试其他方式。'
              : character
                ? ' 当前角色已保存设定图。用户要求画该角色时，说明当前服务无法使用这些设定图，先确认是否改为文生图。用户已明确要求不使用参考图时，可以直接绘制。'
                : ''),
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
            deadline = AbortSignal.timeout(10 * 60_000);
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
              if (bytes > MAX_REFERENCE_BYTES) throw new FileReadError('image-size-exceeded');
              images.push(await files.load(image, signal));
            }
            if (!refs.length && input.useCharacterReferences) {
              if (!maxReferences) throw new FileReadError('image-references-unsupported');
              if (!character || scope.runId !== runId)
                throw new FileReadError('image-reference-missing');
              signal.throwIfAborted();
              const originals = await abortable(
                options.characterReferences.load(character, maxReferences),
                signal,
              );
              if (!originals.length) throw new FileReadError('image-reference-missing');
              if (
                originals.reduce((total, image) => total + image.byteLength, 0) >
                MAX_REFERENCE_BYTES
              )
                throw new FileReadError('image-size-exceeded');
              images.push(...originals);
            }
            const apiKey = await options.resolveCredential({
              providerId: IMAGE_SERVICE_ID,
              endpoint: record.endpoint,
              ciphertext: current.credential,
            });
            if (!apiKey) throw new FileReadError('image-key-unavailable');
            let denied = false;
            let responseStatus: number | undefined;
            let responseDetail: string | undefined;
            let sendUnavailable = false;
            try {
              const data = await options.generate({
                protocol: record.protocol,
                endpoint: record.endpoint,
                model: record.model,
                apiKey,
                prompt: input.prompt,
                images,
                editTransport: record.editTransport,
                resolution: record.resolution,
                ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
                signal,
                fetch: options.fetch,
                beforeSend: async (route) => {
                  signal.throwIfAborted();
                  if (scope.imageOutputTarget)
                    await options.imageOutput?.checkDestination(scope.imageOutputTarget);
                  if (
                    !(await store.beginImageDispatch({ executionId, revision: record.revision }))
                  ) {
                    sendUnavailable = true;
                    throw new FileReadError('image-config-changed');
                  }
                  report('send', {
                    route:
                      route ?? (images.length ? 'POST /images/edits' : 'POST /images/generations'),
                  });
                },
                received: async ({ rejected, status, requestId }) => {
                  report('headers', { status, hasRequestId: Boolean(requestId) });
                  denied = rejected;
                  responseStatus = status;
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
                recordRequestId: async (requestId) => {
                  responseDetail =
                    [
                      responseStatus !== undefined && responseStatus >= 400
                        ? 'HTTP ' + responseStatus
                        : null,
                      'Request ID: ' + requestId,
                    ]
                      .filter(Boolean)
                      .join(' · ') || undefined;
                  if (responseDetail)
                    await store.recordImageResponse({
                      executionId,
                      rejected: denied,
                      detail: responseDetail,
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
              const output = scope.imageOutputTarget
                ? await options.imageOutput?.afterGeneration(
                    scope.imageOutputTarget,
                    image,
                    data,
                    scope.signal,
                  )
                : undefined;
              return { type: 'generated-image', image, ...(output ? { output } : {}) };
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
