import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { parseKnowledgePdf } from './pdf-parser.ts';
function fixture() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length 44 >>\nstream\nBT /F1 12 Tf 20 700 Td (Knowledge test) Tj ET\nendstream',
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
  let text = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(text));
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  text += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(text));
}
test('real PDF.js extracts managed bytes page by page and records no-text pages', async () => {
  const pages = [];
  const result = await parseKnowledgePdf(
    fixture(),
    async (page) => {
      pages.push(page);
    },
    new AbortController().signal,
  );
  assert.equal(result.pageCount, 2);
  assert.equal(pages[0].page, 1);
  assert.match(pages[0].text, /Knowledge test/);
  assert.equal(pages[1].status, 'no-text');
  assert.equal(result.status, 'partial');
});
test('PDF page budget is reported without claiming a complete extraction', async () => {
  const pages = [];
  const result = await parseKnowledgePdf(
    fixture(),
    async (page) => {
      pages.push(page);
    },
    new AbortController().signal,
    { maxPageBytes: 2 },
  );
  assert.equal(result.status, 'partial');
  assert.equal(pages[0].status, 'failed');
  assert.ok(result.limitations.includes('pdf-page-text-limit'), JSON.stringify({ result, pages }));
});
test('PDF cancellation terminates the parser worker', async () => {
  const controller = new AbortController();
  const parsing = parseKnowledgePdf(fixture(), async () => {}, controller.signal);
  controller.abort(new Error('cancelled-test'));
  await assert.rejects(parsing, /cancelled-test/);
});
test('invalid PDF and startup timeout report failure', async () => {
  const result = await parseKnowledgePdf(
    Uint8Array.of(1, 2),
    async () => {},
    new AbortController().signal,
  );
  assert.equal(result.status, 'failed');
  const timeout = await parseKnowledgePdf(fixture(), async () => {}, new AbortController().signal, {
    pageTimeoutMs: 1,
  });
  assert.equal(timeout.status, 'failed');
  assert.ok(timeout.limitations.includes('pdf-page-timeout'));
});
test('password-protected PDF is preserved as a protected extraction failure', async () => {
  // Generated with pypdf from one blank page and a fixture-only password.
  const bytes = await readFile(new URL('./fixtures/protected.pdf', import.meta.url));
  const result = await parseKnowledgePdf(
    bytes,
    async () => {
      assert.fail('protected content must not be extracted');
    },
    new AbortController().signal,
  );
  assert.equal(result.status, 'failed');
  assert.ok(result.limitations.includes('pdf-protected'));
});
test(
  'built PDF worker and local resources run inside Electron',
  {
    skip: !process.env.LIMEA_KNOWLEDGE_BUILD_DIRECTORY,
  },
  async () => {
    const directory = process.env.LIMEA_KNOWLEDGE_BUILD_DIRECTORY!;
    const workerPath = pathToFileURL(join(directory, 'main/knowledge-pdf-worker.mjs')).href;
    const resourcesPath = join(directory, 'main/pdf-resources');
    const script = `
    import { Worker } from 'node:worker_threads';
    const worker = new Worker(new URL(${JSON.stringify(workerPath)}), {execArgv: []});
    const pages = [];
    worker.on('error', e => { console.error(e); process.exitCode = 1; });
    worker.on('message', async message => {
      if (message.type === 'page') { pages.push(message.page); worker.postMessage({type:'continue'}); }
      if (message.type === 'failed') { console.error(message); await worker.terminate(); process.exitCode=1; }
      if (message.type === 'result') { console.log(JSON.stringify({result:message.result,pages,node:process.versions.node,electron:process.versions.electron})); await worker.terminate(); }
    });
    worker.postMessage({bytes:new Uint8Array(${JSON.stringify([...fixture()])}),resourcesPath:${JSON.stringify(resourcesPath)},maxPages:5000,maxPageBytes:2097152,maxTotalBytes:67108864});
  `;
    const electronPath = createRequire(import.meta.url)('electron') as string;
    const child = spawn(electronPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    assert.equal(code, 0, stderr);
    const result = JSON.parse(stdout.trim().split('\n').at(-1)!);
    assert.equal(result.result.pageCount, 2);
    assert.match(result.pages[0].text, /Knowledge test/);
    assert.equal(result.pages[1].status, 'no-text');
    assert.ok(result.electron);
  },
);
