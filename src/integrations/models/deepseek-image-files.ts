import { createHash, randomUUID } from 'node:crypto';
import type { createAnthropic } from '@ai-sdk/anthropic';
import type { FilePart } from 'ai';
import type { ImageUploadStore } from '../../application/ports/image-upload-store.ts';
import { SharedRequest } from '../../shared/async/shared-request.ts';
import type { ModelImageRoute, RequestImage } from '../../harness/ports/image-request.ts';
import { DEEPSEEK_IMAGE_REQUEST_POLICY } from '../../shared/contracts/image-policy.ts';

const lifetime = 7 * 24 * 60 * 60_000;
const refreshMargin = 60 * 60_000;
const beta = 'files-api-2025-04-14';

// Adapted from dsh d7432673, packages/llm/llm-deepseek/src/request-files.ts.
// Copyright (c) 2026 DeepSeek. MIT License. See LICENSES/DeepSeek-Harness-LICENSE.txt.
function providerRejectedFileId(detail: string): boolean {
  const file = /\bfile(?:[_ -]?(?:id|api|not[_ -]?found|deleted|expired))?/iu.test(detail);
  const missing =
    /(?:expired|not[_ -]?found|deleted|do(?:es)? not exist|not created under (?:this|your) account)/iu.test(
      detail,
    );
  const invalidId =
    /(?:invalid.{0,20}file[_ -]?(?:id|api)|file[_ -]?(?:id|api).{0,20}invalid)/iu.test(detail);
  return file && (missing || invalidId);
}
// Same dsh source: avoid treating file_1 as a mention of file_10.
function detailNamesFileId(detail: string, fileId: string): boolean {
  let index = detail.indexOf(fileId);
  while (index >= 0) {
    const before = detail[index - 1];
    const after = detail[index + fileId.length];
    if (
      (before === undefined || !/[\p{L}\p{N}_-]/u.test(before)) &&
      (after === undefined || !/[\p{L}\p{N}_-]/u.test(after))
    )
      return true;
    index = detail.indexOf(fileId, index + 1);
  }
  return false;
}
async function rejectionDetail(response: Response): Promise<string | undefined> {
  const reader = response.clone().body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 64 * 1024) {
        // clone 的另一分支仍需交给 SDK；不等待 tee 分支的取消完成。
        void reader.cancel().catch(() => {});
        return undefined;
      }
      chunks.push(part.value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      error?: { type?: unknown; code?: unknown; message?: unknown };
    };
    return [value.error?.type, value.error?.code, value.error?.message]
      .filter((field): field is string => typeof field === 'string')
      .join(' ');
  } catch {
    return undefined;
  } finally {
    reader.releaseLock();
  }
}

/** SDK upload/encoding reuse; only credential scoping, durable cache, expiry and bounded repair are local. */
export function createDeepSeekImageFiles(store: ImageUploadStore) {
  const inflight = new Map<string, SharedRequest<string>>();
  return {
    connect(
      connection: { baseURL: string; apiKey: string },
      network: typeof fetch = globalThis.fetch,
    ): {
      route: ModelImageRoute;
      fetch: (
        url: Parameters<typeof fetch>[0],
        init?: RequestInit,
        beforeSend?: () => Promise<void>,
      ) => ReturnType<typeof fetch>;
    } {
      const root = connection.baseURL.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1';
      const apiKey = connection.apiKey;
      const scope = createHash('sha256').update(root).update('\0').update(apiKey).digest('hex');
      const headers = {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': beta,
      };
      let client: ReturnType<ReturnType<typeof createAnthropic>['files']> | undefined;
      const getClient = async () => {
        if (client) return client;
        const { createAnthropic } = await import('@ai-sdk/anthropic');
        client = createAnthropic({
          baseURL: root,
          apiKey,
          fetch: (url, init) => {
            if (init?.body instanceof FormData) {
              init.body.set('expires_after[anchor]', 'created_at');
              init.body.set('expires_after[seconds]', String(lifetime / 1000));
            }
            return network(url, { ...init, redirect: 'error' });
          },
        }).files();
        return client;
      };
      let used = new Map<string, RequestImage>();
      const upload = async (image: RequestImage, signal: AbortSignal) => {
        const cached = await store.findImageUpload({
          scope,
          variantId: image.variantId,
          validAfter: Date.now() + refreshMargin,
        });
        if (cached) return cached.fileId;
        const uploadId = randomUUID();
        await store.beginImageUpload({ uploadId, scope, variantId: image.variantId });
        try {
          if (image.bytes > 32 * 1024 * 1024)
            throw new Error('DeepSeek image upload exceeds 32 MiB');
          const send = async () =>
            (await getClient()).uploadFile({
              data: { type: 'data', data: image.data },
              mediaType: image.mediaType,
              filename: `limea-${image.variantId.replace(/^sha256:/, '')}.${image.mediaType === 'image/jpeg' ? 'jpg' : image.mediaType.slice(6)}`,
              abortSignal: signal,
            });
          let response: Awaited<ReturnType<typeof send>>;
          try {
            response = await send();
          } catch (error) {
            // 只清理本应用已记录、当前凭据作用域下的文件；不枚举或删除用户的其他远端文件。
            if (
              signal.aborted ||
              !/(?:quota|storage|stored files|file count|too many files)/iu.test(
                error instanceof Error ? error.message : '',
              )
            )
              throw error;
            const owned = await store.listImageUploadsForCleanup({ scope, limit: 100 });
            const removed: string[] = [];
            for (const entry of owned) {
              const result = await network(`${root}/files/${encodeURIComponent(entry.fileId)}`, {
                method: 'DELETE',
                headers,
                signal,
                redirect: 'error',
              });
              if (result.ok || result.status === 404) removed.push(entry.fileId);
              await result.body?.cancel();
            }
            await store.invalidateImageUploads({ scope, fileIds: removed });
            response = await send();
          }
          const fileId = response.providerReference['anthropic'];
          const metadata = response.providerMetadata?.['anthropic'];
          const createdAt =
            typeof metadata?.['createdAt'] === 'string' ? Date.parse(metadata['createdAt']) : NaN;
          if (
            typeof fileId !== 'string' ||
            !fileId ||
            metadata?.['sizeBytes'] !== image.bytes ||
            !Number.isSafeInteger(createdAt) ||
            createdAt + lifetime <= Date.now()
          )
            throw new Error('Invalid uploaded image metadata');
          await store.finishImageUpload({
            uploadId,
            scope,
            variantId: image.variantId,
            fileId,
            bytes: image.bytes,
            createdAt,
            expiresAt: createdAt + lifetime,
          });
          return fileId;
        } catch (error) {
          await store.failImageUpload(uploadId);
          throw error;
        }
      };
      const ensure = (image: RequestImage, signal: AbortSignal) => {
        signal.throwIfAborted();
        const key = `${scope}\0${image.variantId}`;
        let shared = inflight.get(key);
        if (!shared || shared.controller.signal.aborted) {
          const request = new SharedRequest<string>((sharedSignal) => upload(image, sharedSignal));
          shared = request;
          inflight.set(key, request);
          void request.promise
            .finally(() => {
              if (inflight.get(key) === request) inflight.delete(key);
            })
            .catch(() => {});
        }
        return shared.wait(signal);
      };
      const route: ModelImageRoute = {
        policy: DEEPSEEK_IMAGE_REQUEST_POLICY,
        async resolveFiles(images, signal) {
          used = new Map();
          const files = new Map<string, FilePart['data']>();
          for (const image of images) {
            signal.throwIfAborted();
            const limit = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
            const fileId = await ensure(image, limit);
            files.set(image.variantId, { type: 'reference', reference: { anthropic: fileId } });
            used.set(fileId, image);
          }
          return files;
        },
      };
      const wrappedFetch = async (
        url: Parameters<typeof fetch>[0],
        init?: RequestInit,
        beforeSend?: () => Promise<void>,
      ) => {
        // 修复只发生在明确拒绝文件标识的 400 响应、尚无流式输出时，最多重发一次。
        await beforeSend?.();
        let response = await network(url, { ...init, redirect: 'error' });
        const requestUrl = url instanceof Request ? url.url : String(url);
        if (
          response.status !== 400 ||
          requestUrl !== `${root}/messages` ||
          typeof init?.body !== 'string' ||
          used.size === 0
        )
          return response;
        const errorBody = await rejectionDetail(response);
        if (!errorBody || !providerRejectedFileId(errorBody)) return response;
        const body = JSON.parse(init.body) as { messages?: unknown };
        const present = new Set<string>();
        const visit = (value: unknown, apply: (source: Record<string, unknown>) => void) => {
          if (Array.isArray(value)) {
            for (const item of value) visit(item, apply);
          } else if (value && typeof value === 'object') {
            const record = value as Record<string, unknown>;
            if (
              record['type'] === 'file' &&
              typeof record['file_id'] === 'string' &&
              used.has(record['file_id'])
            )
              apply(record);
            for (const child of Object.values(record))
              if (child && typeof child === 'object') visit(child, apply);
          }
        };
        visit(body.messages, (source) => present.add(String(source['file_id'])));
        if (!present.size) return response;
        await response.body?.cancel();
        const named = [...present].filter((id) => detailNamesFileId(errorBody, id));
        const rejected = named.length ? named : [...present];
        await store.invalidateImageUploads({ scope, fileIds: rejected });
        const signal = init.signal ?? new AbortController().signal;
        const replacement = new Map<string, string>();
        for (const fileId of rejected)
          replacement.set(
            fileId,
            await ensure(used.get(fileId)!, AbortSignal.any([signal, AbortSignal.timeout(60_000)])),
          );
        visit(body.messages, (source) => {
          const id = String(source['file_id']);
          if (replacement.has(id)) source['file_id'] = replacement.get(id)!;
        });
        for (const [oldId, newId] of replacement) {
          used.set(newId, used.get(oldId)!);
          used.delete(oldId);
        }
        await beforeSend?.();
        response = await network(url, { ...init, body: JSON.stringify(body), redirect: 'error' });
        if (response.status === 400) {
          const detail = await rejectionDetail(response);
          if (detail && providerRejectedFileId(detail)) {
            const mentioned = [...replacement.values()].filter((id) =>
              detailNamesFileId(detail, id),
            );
            await store.invalidateImageUploads({
              scope,
              fileIds: mentioned.length ? mentioned : [...replacement.values()],
            });
          }
        }
        return response;
      };
      return { route, fetch: wrappedFetch };
    },
  };
}
