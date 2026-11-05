import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, symlink, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import {
  copyKnowledgeSource,
  inspectApprovedSource,
  scanKnowledgeDirectoryPage,
} from './source-io.ts';
import { parseKnowledgeText, splitKnowledgeText } from './text-parser.ts';
const signal = () => new AbortController().signal;
test('directory pages enumerate more than 100 files and preserve exclusions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-knowledge-scan-'));
  try {
    await Promise.all(
      Array.from({ length: 275 }, (_, i) => writeFile(join(root, `${i}.md`), '资料')),
    );
    await writeFile(join(root, 'unsupported.zip'), 'zip');
    const inspected = await inspectApprovedSource(root);
    let cursor;
    const seen = [];
    do {
      const page = await scanKnowledgeDirectoryPage({
        ...inspected,
        cursor,
        signal: signal(),
        limit: 64,
      });
      seen.push(...page.entries);
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(seen.length, 276);
    assert.equal(new Set(seen.map((entry) => entry.relativePath)).size, 276);
    assert.equal(
      seen.find((entry) => entry.relativePath === 'unsupported.zip')?.kind,
      'unsupported',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('directory mutation rejects an old persisted page cursor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-knowledge-cursor-'));
  try {
    await writeFile(join(root, 'a.txt'), 'a');
    await writeFile(join(root, 'b.txt'), 'b');
    const inspected = await inspectApprovedSource(root);
    const first = await scanKnowledgeDirectoryPage({ ...inspected, signal: signal(), limit: 1 });
    await mkdir(join(root, 'new-directory'));
    await assert.rejects(
      scanKnowledgeDirectoryPage({ ...inspected, cursor: first.nextCursor, signal: signal() }),
      /directory-changed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('copy writes bounded chunks, verifies path identity, and survives original deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-knowledge-copy-'));
  try {
    const path = join(root, 'source.txt');
    const bytes = Buffer.from('中文🙂\r\n'.repeat(60_000));
    await writeFile(path, bytes);
    const inspected = await inspectApprovedSource(path);
    const chunks: Uint8Array[] = [];
    const result = await copyKnowledgeSource({
      ...inspected,
      expectedIdentity: inspected.identity,
      signal: signal(),
      onChunk: async (chunk) => {
        chunks.push(Uint8Array.from(chunk));
      },
    });
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.length <= 256 * 1024));
    assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
    await rm(path);
    assert.equal(Buffer.concat(chunks).toString('utf8'), bytes.toString('utf8'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('mutation during copy cannot seal already staged chunks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-knowledge-mutation-'));
  try {
    const path = join(root, 'source.txt');
    await writeFile(path, Buffer.alloc(300_000, 65));
    const inspected = await inspectApprovedSource(path);
    await assert.rejects(
      copyKnowledgeSource({
        ...inspected,
        expectedIdentity: inspected.identity,
        signal: signal(),
        onChunk: async (_chunk, index) => {
          if (!index) await writeFile(path, 'changed');
        },
      }),
      /source-changed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('oversized originals are recorded and never copied', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-knowledge-size-'));
  try {
    const path = join(root, 'large.txt');
    await writeFile(path, '');
    await truncate(path, 50 * 1024 * 1024 + 1);
    const inspected = await inspectApprovedSource(root);
    const page = await scanKnowledgeDirectoryPage({ ...inspected, signal: signal() });
    assert.equal(page.entries[0].reason, 'source-byte-limit');
    assert.equal(page.entries[0].kind, 'rejected');
    let writes = 0;
    await assert.rejects(
      copyKnowledgeSource({
        ...inspected,
        relativePath: 'large.txt',
        expectedIdentity: page.entries[0].identity!,
        signal: signal(),
        onChunk: async () => {
          writes++;
        },
      }),
      /source-byte-limit/,
    );
    assert.equal(writes, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('junction escape is listed and cannot be read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-knowledge-link-'));
  const outside = await mkdtemp(join(tmpdir(), 'limea-knowledge-outside-'));
  try {
    await writeFile(join(outside, 'secret.txt'), 'secret');
    await symlink(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    const inspected = await inspectApprovedSource(root);
    const page = await scanKnowledgeDirectoryPage({ ...inspected, signal: signal() });
    assert.equal(page.entries[0].kind, 'rejected');
    await assert.rejects(
      copyKnowledgeSource({
        ...inspected,
        relativePath: 'escape/secret.txt',
        expectedIdentity: 'unknown',
        signal: signal(),
        onChunk: async () => {},
      }),
      /link-denied/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
test('text decoding is lossless for UTF-8 and BOM UTF-16, rejects malformed bytes', () => {
  const value = '中文🙂\r\n第二行\r第三行\n';
  for (const bytes of [
    Buffer.from(value),
    Buffer.concat([Buffer.from([255, 254]), Buffer.from(value, 'utf16le')]),
  ]) {
    const parsed = parseKnowledgeText(bytes);
    assert.equal(parsed.blocks.map((block) => block.text).join(''), value);
    assert.equal(parsed.blocks[0].endLine, 4);
  }
  const bigEndian = Buffer.from(value, 'utf16le').swap16();
  assert.equal(
    parseKnowledgeText(Buffer.concat([Buffer.from([254, 255]), bigEndian])).blocks[0].text,
    value,
  );
  assert.throws(() => parseKnowledgeText(Uint8Array.of(0xc3, 0x28)), /unsupported-encoding/);
  assert.throws(() => parseKnowledgeText(Buffer.from('abc', 'utf16le')), /unsupported-encoding/);
  const text = 'a'.repeat(8191) + '🙂\r\nrest';
  const blocks = splitKnowledgeText(text);
  assert.equal(blocks.map((block) => block.text).join(''), text);
  assert.equal(blocks[0].endOffset, 8191);
});
