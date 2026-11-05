import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { KNOWLEDGE_SOURCE_BYTES, KnowledgeSourceError } from './source-io.ts';

export const KNOWLEDGE_PDF_EXTRACTOR = 'pdfjs-6.5.438-text-1';
export interface KnowledgePdfPage {
  page: number;
  status: 'text' | 'no-text' | 'failed';
  text: string;
  error?: string;
}
export interface KnowledgePdfResult {
  pageCount: number | null;
  status: 'complete' | 'partial' | 'failed';
  limitations: string[];
}
export interface KnowledgePdfOptions {
  workerPath?: string | URL;
  resourcesPath?: string;
  pageTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxPages?: number;
  maxPageBytes?: number;
  maxTotalBytes?: number;
}
export function knowledgePdfRuntime(options: KnowledgePdfOptions = {}) {
  const localDirectory = dirname(fileURLToPath(import.meta.url)).replace(
    /app\.asar(?=[\\/])/,
    'app.asar.unpacked',
  );
  const bundled = join(localDirectory, 'knowledge-pdf-worker.mjs');
  const resourcesPath =
    options.resourcesPath ??
    (existsSync(join(localDirectory, 'pdf-resources'))
      ? join(localDirectory, 'pdf-resources')
      : dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')));
  return {
    workerPath:
      options.workerPath ??
      (existsSync(bundled) ? bundled : new URL('./pdf-worker.ts', import.meta.url)),
    resourcesPath,
  };
}
/** Deterministic local parsing only. The caller provides sealed, managed bytes. */
export async function parseKnowledgePdf(
  bytes: Uint8Array,
  onPage: (page: KnowledgePdfPage) => Promise<void>,
  signal: AbortSignal,
  options: KnowledgePdfOptions = {},
): Promise<KnowledgePdfResult> {
  signal.throwIfAborted();
  if (bytes.byteLength > KNOWLEDGE_SOURCE_BYTES)
    throw new KnowledgeSourceError('source-byte-limit');
  const runtime = knowledgePdfRuntime(options);
  const worker = new Worker(runtime.workerPath, {
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
  });
  let pageTimer: ReturnType<typeof setTimeout>;
  let totalTimer: ReturnType<typeof setTimeout>;
  let abort: () => void = () => {};
  let pageCount: number | null = null;
  let completed = 0;
  let pendingWrite: Promise<void> = Promise.resolve();
  try {
    return await new Promise<KnowledgePdfResult>((resolve, reject) => {
      let settled = false;
      const finish = (result: KnowledgePdfResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(pageTimer);
        clearTimeout(totalTimer);
        resolve(result);
      };
      const failure = (reason: string) =>
        finish({
          pageCount,
          status: completed ? 'partial' : 'failed',
          limitations: [reason, `unextracted-from-page:${completed + 1}`],
        });
      abort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(pageTimer);
        clearTimeout(totalTimer);
        reject(signal.reason ?? new KnowledgeSourceError('cancelled'));
      };
      signal.addEventListener('abort', abort, { once: true });
      const arm = () => {
        clearTimeout(pageTimer);
        pageTimer = setTimeout(() => failure('pdf-page-timeout'), options.pageTimeoutMs ?? 30_000);
      };
      totalTimer = setTimeout(
        () => failure('pdf-total-timeout'),
        options.totalTimeoutMs ?? 300_000,
      );
      arm();
      worker.on(
        'message',
        (message: {
          type: string;
          pageCount?: number;
          page?: KnowledgePdfPage;
          result?: KnowledgePdfResult;
          error?: string;
        }) => {
          if (settled) return;
          if (message.type === 'document') {
            pageCount = message.pageCount ?? null;
            arm();
          } else if (message.type === 'page-start') arm();
          else if (message.type === 'page' && message.page) {
            clearTimeout(pageTimer);
            // The worker waits for this durable page write before beginning another page.
            pendingWrite = onPage(message.page).then(
              () => {
                if (settled) return;
                completed++;
                arm();
                worker.postMessage({ type: 'continue' });
              },
              (error: unknown) => {
                if (settled) return;
                settled = true;
                clearTimeout(totalTimer);
                reject(error);
              },
            );
          } else if (message.type === 'result' && message.result) finish(message.result);
          else if (message.type === 'failed') failure(message.error ?? 'pdf-extraction-failed');
        },
      );
      worker.once('error', () => failure('pdf-worker-failed'));
      worker.once('exit', () => failure('pdf-worker-exited'));
      const copy = Uint8Array.from(bytes);
      worker.postMessage(
        {
          bytes: copy,
          resourcesPath: runtime.resourcesPath,
          maxPages: Math.min(options.maxPages ?? 5_000, 5_000),
          maxPageBytes: Math.min(options.maxPageBytes ?? 2 * 1024 * 1024, 2 * 1024 * 1024),
          maxTotalBytes: Math.min(options.maxTotalBytes ?? 64 * 1024 * 1024, 64 * 1024 * 1024),
        },
        [copy.buffer],
      );
      if (signal.aborted) abort();
    });
  } finally {
    signal.removeEventListener('abort', abort);
    await worker.terminate();
    await pendingWrite;
  }
}
