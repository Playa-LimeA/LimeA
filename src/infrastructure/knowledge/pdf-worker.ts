import { parentPort } from 'node:worker_threads';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PDFDocumentProxy, TextItem } from 'pdfjs-dist/types/src/display/api';
import type { KnowledgePdfPage, KnowledgePdfResult } from './pdf-parser.ts';

interface Input {
  bytes: Uint8Array;
  resourcesPath: string;
  maxPages: number;
  maxPageBytes: number;
  maxTotalBytes: number;
}
async function extract(input: Input) {
  // Import the pinned distribution beside its worker; no remote scripts or document URLs.
  const moduleUrl = pathToFileURL(join(input.resourcesPath, 'legacy/build/pdf.mjs')).href;
  const pdfjs = (await import(/* @vite-ignore */ moduleUrl)) as typeof import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
    join(input.resourcesPath, 'legacy/build/pdf.worker.mjs'),
  ).href;
  const task = pdfjs.getDocument({
    data: input.bytes,
    cMapUrl: join(input.resourcesPath, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(input.resourcesPath, 'standard_fonts') + '/',
    wasmUrl: join(input.resourcesPath, 'wasm') + '/',
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    disableAutoFetch: true,
    stopAtErrors: true,
  });
  let document: PDFDocumentProxy | undefined;
  try {
    document = await task.promise;
    parentPort!.postMessage({ type: 'document', pageCount: document.numPages });
    const limitations = ['pdf-text-order-may-differ', 'visual-content-not-extracted'];
    let hasFailure = false;
    let textPages = 0;
    let noTextPages = 0;
    let totalBytes = 0;
    const count = Math.min(input.maxPages, document.numPages);
    for (let number = 1; number <= count; number++) {
      parentPort!.postMessage({ type: 'page-start' });
      let output: KnowledgePdfPage;
      let page: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | undefined;
      try {
        page = await document.getPage(number);
        const reader = page.streamTextContent({ includeMarkedContent: false }).getReader();
        let text = '';
        let pageBytes = 0;
        try {
          while (true) {
            const next = await reader.read();
            if (next.done) break;
            for (const item of next.value.items) {
              if (!('str' in item)) continue;
              const token = item as TextItem;
              const value = token.str + (token.hasEOL ? '\n' : ' ');
              pageBytes += Buffer.byteLength(value);
              if (pageBytes > input.maxPageBytes) throw new Error('pdf-page-text-limit');
              if (totalBytes + pageBytes > input.maxTotalBytes)
                throw new Error('pdf-total-text-limit');
              text += value;
            }
          }
        } catch (error) {
          await reader
            .cancel(error instanceof Error ? error : new Error('pdf-page-failed'))
            .catch(() => {});
          throw error;
        } finally {
          reader.releaseLock();
        }
        totalBytes += pageBytes;
        if (text.trim()) textPages++;
        else noTextPages++;
        output = { page: number, status: text.trim() ? 'text' : 'no-text', text };
      } catch (error) {
        hasFailure = true;
        const reason = error instanceof Error ? error.message.slice(0, 512) : 'pdf-page-failed';
        output = { page: number, status: 'failed', text: '', error: reason };
        if (!limitations.includes(reason)) limitations.push(reason);
      } finally {
        page?.cleanup();
      }
      const continued = new Promise<void>((resolve) =>
        parentPort!.once('message', () => resolve()),
      );
      parentPort!.postMessage({ type: 'page', page: output });
      await continued;
      if (output.error === 'pdf-total-text-limit') break;
    }
    if (document.numPages > input.maxPages) limitations.push('pdf-page-count-limit');
    if (!textPages) limitations.push('no-extractable-text');
    else if (noTextPages) limitations.push('pages-without-extractable-text');
    const result: KnowledgePdfResult = {
      pageCount: document.numPages,
      status:
        hasFailure || document.numPages > input.maxPages || noTextPages ? 'partial' : 'complete',
      limitations,
    };
    parentPort!.postMessage({ type: 'result', result });
  } finally {
    await task.destroy();
  }
}
parentPort!.once('message', (input: Input) => {
  void extract(input).catch((error: unknown) => {
    const name = error instanceof Error ? error.name : '';
    parentPort!.postMessage({
      type: 'failed',
      error: name === 'PasswordException' ? 'pdf-protected' : 'pdf-invalid-or-extraction-failed',
    });
  });
});
