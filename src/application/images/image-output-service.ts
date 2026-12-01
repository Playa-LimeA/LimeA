import { createHash } from 'node:crypto';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type {
  GeneratedImageOutput,
  GeneratedImageOutputView,
  ImageOutputRequest,
  ImageOutputTarget,
} from '../../shared/contracts/image-generation.ts';
import type { ImageReadResult } from '../../shared/contracts/tools/image-read.ts';
import type { ImageOutputRecord, ImageOutputStore } from '../ports/image-generation-store.ts';
import type { ImageOutputFiles } from '../ports/image-output-files.ts';

function view(record: ImageOutputRecord): GeneratedImageOutput {
  return {
    path: record.target.path,
    status:
      record.status === 'writing' ? 'saving' : record.status === 'ready' ? 'failed' : record.status,
    ...(record.errorCode ? { errorCode: record.errorCode } : {}),
  };
}

function failure(path: string, error: unknown): GeneratedImageOutput {
  return {
    path,
    status: 'failed',
    errorCode: error instanceof FileReadError ? error.code : 'file-write-io-failed',
  };
}

export function createImageOutputService(
  store: ImageOutputStore,
  files: ImageOutputFiles,
  workspaceRoot: (sessionId: string) => Promise<string | null>,
) {
  // Serialize writes and reconciliation for the same execution in this backend.
  const operations = new Map<string, Promise<unknown>>();
  const retries = new Map<string, Promise<GeneratedImageOutputView>>();
  function serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    const pending = (operations.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
    operations.set(id, pending);
    return pending.finally(() => {
      if (operations.get(id) === pending) operations.delete(id);
    });
  }

  async function outputView(
    input: ImageOutputRequest,
    output: GeneratedImageOutput,
    target: ImageOutputTarget,
  ): Promise<GeneratedImageOutputView> {
    return {
      ...output,
      canRetry:
        (output.status === 'failed' || output.status === 'unknown') &&
        (await workspaceRoot(input.sessionId)) === target.root &&
        (await files.hasSource(input.executionId).catch(() => false)),
    };
  }

  async function saveClaimed(
    id: string,
    record: ImageOutputRecord,
    signal: AbortSignal,
  ): Promise<GeneratedImageOutput> {
    const target = record.target;
    try {
      await files.checkDestination(target);
      const { bytes, digest } = await files.prepare(id, record.sourceDigest, target, signal);
      if (!(await store.setImageOutputDigest(id, digest)))
        throw new FileReadError('image-output-unconfirmed');
      await files.write(target, bytes, signal);
    } catch (error) {
      const output = failure(target.path, error);
      const recorded = await store
        .finishImageOutput({
          executionId: id,
          from: 'writing',
          status: 'failed',
          ...(output.errorCode ? { errorCode: output.errorCode } : {}),
        })
        .catch(() => false);
      return recorded ? output : { path: target.path, status: 'unknown' };
    }
    const saved = await store
      .finishImageOutput({ executionId: id, from: 'writing', status: 'saved' })
      .catch(() => false);
    if (!saved) return { path: target.path, status: 'unknown' };
    await files.discard(id).catch(() => {});
    return { path: target.path, status: 'saved' };
  }

  async function read(input: ImageOutputRequest) {
    let record = await store.readImageOutput(input);
    if (record?.status === 'writing') {
      // No writer can still hold the claim while this operation has exclusive access.
      await store.finishImageOutput({
        executionId: input.executionId,
        from: 'writing',
        status: 'unknown',
      });
      record = await store.readImageOutput(input);
    }
    if (
      record?.status === 'unknown' &&
      record.outputDigest &&
      (await workspaceRoot(input.sessionId)) === record.target.root &&
      (await files
        .matches(record.target, record.outputDigest, AbortSignal.timeout(10_000))
        .catch(() => false))
    ) {
      if (
        await store.finishImageOutput({
          executionId: input.executionId,
          from: 'unknown',
          status: 'saved',
        })
      ) {
        await files.discard(input.executionId).catch(() => {});
        const { errorCode: _errorCode, ...saved } = record;
        return { ...saved, status: 'saved' as const };
      }
      return store.readImageOutput(input);
    }
    return record;
  }

  return {
    checkDestination: files.checkDestination,
    afterGeneration(
      target: ImageOutputTarget,
      image: ImageReadResult,
      bytes: Uint8Array,
      signal: AbortSignal,
    ): Promise<GeneratedImageOutput> {
      const executionId = image.imageRefId;
      return serial(executionId, async () => {
        const sourceDigest = createHash('sha256').update(bytes).digest('hex');
        // Record the durable gallery image before staging a separate copy for workspace retries.
        if (!(await store.stageImageOutput({ executionId, target, sourceDigest, image })))
          return failure(target.path, new FileReadError('image-output-unconfirmed'));
        try {
          await files.stage(executionId, bytes, AbortSignal.timeout(15_000));
        } catch (error) {
          const output = failure(target.path, error);
          await store
            .finishImageOutput({
              executionId,
              from: 'ready',
              status: 'failed',
              ...(output.errorCode ? { errorCode: output.errorCode } : {}),
            })
            .catch(() => false);
          return output;
        }
        if (!(await store.claimImageOutput(executionId, 'ready')))
          return failure(target.path, new FileReadError('image-output-unconfirmed'));
        return saveClaimed(executionId, { target, sourceDigest, status: 'writing' }, signal);
      }).catch((error: unknown) => failure(target.path, error));
    },
    status(input: ImageOutputRequest) {
      return serial(input.executionId, async () => {
        const record = await read(input);
        return record ? outputView(input, view(record), record.target) : undefined;
      });
    },
    retry(input: ImageOutputRequest): Promise<GeneratedImageOutputView> {
      const id = input.executionId;
      // Coalesce duplicate clicks without sharing the result across authorization scopes.
      const key = JSON.stringify([id, input.sessionId, input.messageId]);
      const existing = retries.get(key);
      if (existing) return existing;
      const pending = serial(id, async () => {
        const record = await read(input);
        if (!record || (await workspaceRoot(input.sessionId)) !== record.target.root)
          throw new FileReadError('file-write-path-denied');
        const current = await outputView(input, view(record), record.target);
        if (!current.canRetry || record.status === 'saved' || record.status === 'writing')
          return current;
        if (!(await store.claimImageOutput(id, record.status))) {
          const latest = await store.readImageOutput(input);
          if (!latest) throw new FileReadError('image-output-unconfirmed');
          return outputView(input, view(latest), latest.target);
        }
        const output = await saveClaimed(id, record, AbortSignal.timeout(15_000));
        return outputView(input, output, record.target);
      }).finally(() => retries.delete(key));
      retries.set(key, pending);
      return pending;
    },
    initialize() {
      return files.prune((id) => store.imageOutputSourceRetained(id));
    },
  };
}
