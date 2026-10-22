import { Worker } from 'node:worker_threads';
import {
  FILE_LIMITS,
  type HighlightResult,
  type PreviewResult,
} from '../../shared/contracts/files.ts';

export function createFileHighlighter(workerPath: string) {
  const workers = new Set<Worker>();
  return {
    count: () => workers.size,
    async highlight(preview: PreviewResult, signal: AbortSignal): Promise<HighlightResult> {
      const base = { previewId: preview.previewId, fileVersion: preview.fileVersion };
      const plain = (reason: string): HighlightResult => ({ kind: 'plain', ...base, reason });
      if (preview.kind !== 'text' && preview.kind !== 'truncated') return plain('non-text');
      const lines = preview.content.split('\n');
      if (preview.language === 'text') return plain('language');
      if (
        Buffer.byteLength(preview.content) > FILE_LIMITS.highlightBytes ||
        lines.length > FILE_LIMITS.highlightLines ||
        lines.some((line) => line.length > FILE_LIMITS.highlightLineLength)
      )
        return plain('budget');
      signal.throwIfAborted();
      let worker: Worker;
      try {
        worker = new Worker(workerPath, { resourceLimits: { maxOldGenerationSizeMb: 96 } });
      } catch {
        return plain('worker-unavailable');
      }
      workers.add(worker);
      let timer: ReturnType<typeof setTimeout>;
      let onAbort: () => void = () => {};
      try {
        return await new Promise<HighlightResult>((resolve) => {
          let settled = false;
          const finish = (value: HighlightResult) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(value);
            }
          };
          onAbort = () => finish(plain('cancelled'));
          signal.addEventListener('abort', onAbort, { once: true });
          timer = setTimeout(
            () => finish(plain('worker-unavailable')),
            FILE_LIMITS.highlightPrepareMs,
          );
          worker.on(
            'message',
            (message: {
              type: string;
              tokens?: import('../../shared/contracts/files').HighlightToken[][];
              fg?: string;
              bg?: string;
            }) => {
              if (settled) return;
              if (message.type === 'ready') {
                clearTimeout(timer);
                // 每次任务都会冷启动；语言规则在首次分词时编译，不能按热启动限时。
                timer = setTimeout(
                  () => finish(plain('timeout')),
                  FILE_LIMITS.highlightExecutionMs,
                );
                worker.postMessage({ code: preview.content, language: preview.language });
              } else if (message.type === 'result' && message.tokens) {
                const tokens = message.tokens;
                const valid = tokens
                  .flat()
                  .every(
                    (token) =>
                      Number.isSafeInteger(token.offset) &&
                      token.offset >= 0 &&
                      preview.content.slice(token.offset, token.offset + token.content.length) ===
                        token.content,
                  );
                if (
                  !valid ||
                  tokens.reduce((count, line) => count + line.length, 0) >
                    FILE_LIMITS.highlightTokens ||
                  Buffer.byteLength(JSON.stringify(message)) > FILE_LIMITS.highlightOutputBytes
                )
                  finish(plain('output-budget'));
                else
                  finish({
                    kind: 'highlighted',
                    ...base,
                    tokens,
                    ...(message.fg ? { fg: message.fg } : {}),
                    ...(message.bg ? { bg: message.bg } : {}),
                  });
              } else finish(plain('failed'));
            },
          );
          worker.once('error', () => finish(plain('worker-unavailable')));
          worker.once('exit', () => finish(plain('worker-unavailable')));
          if (signal.aborted) onAbort();
        });
      } finally {
        signal.removeEventListener('abort', onAbort);
        await worker.terminate();
        workers.delete(worker);
      }
    },
    async dispose() {
      await Promise.allSettled([...workers].map((worker) => worker.terminate()));
      workers.clear();
    },
  };
}
