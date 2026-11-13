import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ConversationStore } from '../ports/conversation-store.ts';
import {
  messageImageInputSchema,
  type MessageImage,
  type MessageImageInput,
} from '../../shared/contracts/local-images.ts';
import { localImageSources } from '../../shared/local-image-reference.ts';
import type { FilePreviews } from '../ports/file-browser-system.ts';
import type { WorkspacePaths } from '../ports/workspace-paths.ts';

export function createMessageImageService(
  store: ConversationStore,
  /** 预览读取与工作区真实路径核对，由后台装配注入基础设施实现。 */
  files: { previews: FilePreviews; paths: Pick<WorkspacePaths, 'canonicalWorkspace'> },
) {
  const pending = new Map<string, Promise<MessageImage>>();
  const shutdown = new AbortController();
  const jobs = new Set<Promise<void>>();
  const captured = new Set<string>();
  const scheduled = new Set<string>();
  const rerun = new Set<string>();
  async function read(request: MessageImageInput): Promise<MessageImage> {
    const message = await store.getMessage(request.messageId);
    if (!message || message.sessionId !== request.sessionId || message.role !== 'assistant')
      throw new Error('image-reference-missing');
    const sources = [
      ...new Set(
        message.parts
          .filter((part) => part.kind === 'text')
          .flatMap((part) => localImageSources(part.text)),
      ),
    ].slice(0, 24);
    // The Markdown renderer percent-encodes Unicode and spaces. Keep the persisted
    // key from the original message, so both forms resolve to the same snapshot.
    const source = sources.find((candidate) => {
      try {
        return decodeURIComponent(candidate) === decodeURIComponent(request.source);
      } catch {
        return false;
      }
    });
    if (!source) throw new Error('image-reference-missing');
    const input = { ...request, source };
    const saved = await store.getSavedMessageImage(input);
    if (saved && !input.current)
      return saved.state === 'pending'
        ? { ...saved, state: 'unavailable', error: 'capture-interrupted' }
        : saved;
    const value: MessageImage = { state: 'pending', source: input.source, capturedAt: Date.now() };
    if (!input.current) await store.saveMessageImage({ ...input, value });
    try {
      const run = await store.getRun(message.runId);
      if (!run?.workspaceRoot) throw new Error('workspace-unavailable');
      const root = await files.paths.canonicalWorkspace(run.workspaceRoot);
      if (root !== run.workspaceRoot) throw new Error('workspace-changed');
      let requested = input.source;
      if (/^file:/i.test(requested)) {
        const url = new URL(requested);
        if (url.hostname || url.search || url.hash) throw new Error('path-denied');
        requested = fileURLToPath(url);
      } else {
        requested = decodeURIComponent(requested);
      }
      if (requested.includes('\0') || requested.startsWith('\\\\') || requested.startsWith('//'))
        throw new Error('path-denied');
      const absolute = isAbsolute(requested) ? resolve(requested) : resolve(root, requested);
      const local = relative(root, absolute).split(sep).join('/');
      const inside = local !== '..' && !local.startsWith('../') && !isAbsolute(local);
      let previewRoot = root;
      let path = local;
      if (!inside) {
        if (!(await store.findReadableImage({ sessionId: input.sessionId, path: absolute })))
          throw new Error('path-denied');
        previewRoot = await files.paths.canonicalWorkspace(dirname(absolute));
        if (previewRoot !== dirname(absolute)) throw new Error('path-denied');
        path = basename(absolute);
      }
      const resolved = await files.previews.resolvePath(previewRoot, path);
      const { result } = await files.previews.readPreview(
        previewRoot,
        path,
        { byteOffset: 0, startLine: 1 },
        AbortSignal.any([shutdown.signal, AbortSignal.timeout(10_000)]),
      );
      if (result.kind !== 'image') throw new Error('image-type-unsupported');
      Object.assign(value, {
        state: 'ready',
        image: result.image,
        sourceSize: result.source,
        path: resolved,
        size: result.size,
        ...(inside && run.workspaceId ? { workspaceId: run.workspaceId, relativePath: local } : {}),
      });
    } catch (error) {
      value.state = 'unavailable';
      value.error = error instanceof Error ? error.message : 'image-unavailable';
    }
    if (!input.current) await store.saveMessageImage({ ...input, value });
    return value;
  }
  function get(raw: MessageImageInput) {
    shutdown.signal.throwIfAborted();
    const input = messageImageInputSchema.parse(raw);
    const key = JSON.stringify([
      input.sessionId,
      input.messageId,
      decodeURIComponent(input.source),
      input.current === true,
    ]);
    const existing = pending.get(key);
    if (existing) return existing;
    const promise = read(input).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }
  async function capture(messageId: string) {
    const message = await store.getMessage(messageId);
    if (!message || message.role !== 'assistant') return;
    const sources = [
      ...new Set(
        message.parts
          .filter((part) => part.kind === 'text')
          .flatMap((part) => localImageSources(part.text)),
      ),
    ].slice(0, 24);
    for (const source of sources) {
      if (shutdown.signal.aborted) return;
      const key = JSON.stringify([messageId, source]);
      if (captured.has(key)) continue;
      try {
        await get({ sessionId: message.sessionId, messageId, source });
      } catch {
        // Invalid/incomplete references and removed messages must not block other images.
        continue;
      }
      captured.add(key);
      if (captured.size > 512) captured.delete(captured.values().next().value!);
    }
  }
  return {
    get,
    capture,
    schedule(messageId: string) {
      if (shutdown.signal.aborted) return;
      if (scheduled.has(messageId)) {
        rerun.add(messageId);
        return;
      }
      scheduled.add(messageId);
      const task = (async () => {
        do {
          rerun.delete(messageId);
          await capture(messageId);
        } while (rerun.has(messageId) && !shutdown.signal.aborted);
      })()
        .catch(() => undefined)
        .finally(() => {
          jobs.delete(task);
          scheduled.delete(messageId);
          rerun.delete(messageId);
        });
      jobs.add(task);
    },
    async dispose() {
      shutdown.abort();
      await Promise.allSettled([...jobs, ...pending.values()]);
    },
  };
}
