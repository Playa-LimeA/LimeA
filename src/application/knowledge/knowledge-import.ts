import { createHash, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type {
  KnowledgeExtraction,
  KnowledgeManifestEntry,
  KnowledgeTextBlock,
} from '../../shared/contracts/knowledge.ts';
import {
  copyKnowledgeSource,
  inspectApprovedSource,
  KnowledgeSourceError,
  scanKnowledgeDirectoryPage,
  sourceFailureCode,
} from '../../infrastructure/knowledge/source-io.ts';
import {
  KNOWLEDGE_TEXT_PARSER_VERSION,
  parseKnowledgeText,
  splitKnowledgeText,
} from '../../infrastructure/knowledge/text-parser.ts';
import {
  KNOWLEDGE_PDF_EXTRACTOR,
  parseKnowledgePdf,
  type KnowledgePdfOptions,
} from '../../infrastructure/knowledge/pdf-parser.ts';
import { AsyncLimiter } from '../../infrastructure/concurrency/async-limiter.ts';

const extractionLimiter = new AsyncLimiter(2);

function stableId(kind: string, ...parts: string[]): string {
  return `${kind}_${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)}`;
}
export interface KnowledgeScanInput {
  baseId: string;
  approvedPath: string;
  operationKey: string;
  manifestId?: string;
  recursive?: boolean;
  limit?: number;
}
export interface KnowledgeImportInput {
  baseId: string;
  manifestId: string;
  approvedPath: string;
  entryIds?: string[];
  limit?: number;
  retryFailed?: boolean;
  sourceId?: string;
}
/** Authorization is checked by the application/tool boundary before every invocation. */
export function createKnowledgeImporter(options: {
  store: KnowledgeStore;
  pdf?: KnowledgePdfOptions;
  now?: () => number;
}) {
  const store = options.store;
  const now = options.now ?? Date.now;
  async function manifestFor(baseId: string, manifestId: string) {
    const manifest = await store.getKnowledgeManifest(manifestId);
    if (!manifest || manifest.baseId !== baseId)
      throw new KnowledgeSourceError('manifest-not-found');
    return manifest;
  }
  async function managedBytes(versionId: string, byteLength: number, signal: AbortSignal) {
    const bytes = new Uint8Array(byteLength);
    for (let offset = 0; offset < byteLength;) {
      signal.throwIfAborted();
      const chunk = await store.readKnowledgeSourceBytes({
        versionId,
        offset,
        length: Math.min(1024 * 1024, byteLength - offset),
      });
      if (!chunk.length || chunk.length > byteLength - offset)
        throw new KnowledgeSourceError('managed-bytes-incomplete');
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }
  function extract(entry: KnowledgeManifestEntry, signal: AbortSignal) {
    return extractionLimiter.run(() => extractManaged(entry, signal), signal);
  }
  async function extractManaged(entry: KnowledgeManifestEntry, signal: AbortSignal) {
    signal.throwIfAborted();
    const version = await store.getKnowledgeSourceVersion(entry.versionId!);
    if (!version || version.status !== 'sealed')
      throw new KnowledgeSourceError('source-not-sealed');
    const extractor =
      version.format === 'pdf' ? KNOWLEDGE_PDF_EXTRACTOR : KNOWLEDGE_TEXT_PARSER_VERSION;
    const previous = (await store.listKnowledgeExtractions(version.versionId)).find(
      (item) => item.extractor === extractor && item.current && item.status === 'complete',
    );
    if (previous) return previous;
    const extractionId = `kex_${randomUUID()}`;
    let extraction: KnowledgeExtraction = {
      extractionId,
      versionId: version.versionId,
      baseId: entry.baseId,
      extractor,
      encoding: null,
      status: 'extracting',
      current: false,
      pageCount: null,
      limitations: [],
      createdAt: now(),
      finishedAt: null,
    };
    await store.saveKnowledgeExtraction({ extraction, blocks: [] });
    let ordinal = 0;
    const saveBlocks = async (
      blocks: Omit<
        KnowledgeTextBlock,
        'blockId' | 'extractionId' | 'versionId' | 'baseId' | 'ordinal'
      >[],
    ) => {
      for (let offset = 0; offset < blocks.length; offset += 32) {
        signal.throwIfAborted();
        const batch = blocks.slice(offset, offset + 32).map((block) => {
          const blockOrdinal = ordinal++;
          return {
            ...block,
            blockId: stableId('kbl', extractionId, String(blockOrdinal)),
            extractionId,
            versionId: version.versionId,
            baseId: entry.baseId,
            ordinal: blockOrdinal,
          };
        });
        await store.saveKnowledgeExtraction({ extraction, blocks: batch });
      }
    };
    try {
      const bytes = await managedBytes(version.versionId, version.byteLength, signal);
      if (version.format === 'pdf') {
        const result = await parseKnowledgePdf(
          bytes,
          async (page) => {
            if (page.status === 'text')
              await saveBlocks(
                splitKnowledgeText(page.text, page.page).map(({ ordinal: _ordinal, ...block }) => ({
                  ...block,
                  status: 'text' as const,
                })),
              );
            else
              await saveBlocks([
                {
                  text: '',
                  page: page.page,
                  status: page.status,
                  ...(page.error ? { error: page.error } : {}),
                },
              ]);
          },
          signal,
          options.pdf,
        );
        extraction = {
          ...extraction,
          status: result.status,
          pageCount: result.pageCount,
          limitations: result.limitations,
          finishedAt: now(),
        };
      } else {
        const parsed = parseKnowledgeText(bytes);
        extraction = { ...extraction, encoding: parsed.encoding };
        await saveBlocks(
          parsed.blocks.map(({ ordinal: _ordinal, ...block }) => ({
            ...block,
            status: 'text' as const,
          })),
        );
        if (!parsed.blocks.length) await saveBlocks([{ text: '', status: 'no-text' }]);
        extraction = {
          ...extraction,
          status: parsed.status === 'no-text' ? 'partial' : 'complete',
          limitations: parsed.status === 'no-text' ? ['no-extractable-text'] : [],
          finishedAt: now(),
        };
      }
      signal.throwIfAborted();
      return await store.saveKnowledgeExtraction({
        extraction: { ...extraction, current: extraction.status !== 'failed' },
        blocks: [],
      });
    } catch (error) {
      extraction = {
        ...extraction,
        current: ordinal > 0,
        status: ordinal ? 'partial' : 'failed',
        limitations: [signal.aborted ? 'extraction-interrupted' : sourceFailureCode(error)],
        finishedAt: now(),
      };
      await store.saveKnowledgeExtraction({ extraction, blocks: [] });
      if (signal.aborted) throw error;
      return extraction;
    }
  }
  return {
    /** Exactly one directory page; scanComplete is true only after the durable queue is empty. */
    async scan(input: KnowledgeScanInput, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!input.operationKey || input.operationKey.length > 256)
        throw new KnowledgeSourceError('invalid-operation-key');
      const inspected = await inspectApprovedSource(input.approvedPath);
      const manifestId = input.manifestId ?? stableId('kmf', input.baseId, input.operationKey);
      let manifest = await store.getKnowledgeManifest(manifestId);
      if (!manifest) {
        manifest = {
          manifestId,
          baseId: input.baseId,
          rootPath: inspected.approvedPath,
          rootIdentity: inspected.rootIdentity,
          recursive: input.recursive ?? true,
          status: 'scanning',
          revision: 1,
          pendingDirectories: inspected.kind === 'directory' ? ['.'] : [],
          directoryCursors: {},
          error: null,
          createdAt: now(),
          updatedAt: now(),
        };
        const entries: KnowledgeManifestEntry[] =
          inspected.kind === 'file'
            ? [
                {
                  entryId: stableId('kme', manifestId, '.'),
                  manifestId,
                  baseId: input.baseId,
                  path: inspected.approvedPath,
                  relativePath: '.',
                  identity: inspected.identity,
                  byteLength: inspected.byteLength,
                  format: inspected.format ?? null,
                  status:
                    inspected.format && inspected.byteLength <= 50 * 1024 * 1024
                      ? 'pending'
                      : 'excluded',
                  reason: !inspected.format
                    ? 'unsupported-type'
                    : inspected.byteLength > 50 * 1024 * 1024
                      ? 'source-byte-limit'
                      : null,
                  versionId: null,
                  updatedAt: now(),
                },
              ]
            : [];
        if (inspected.kind === 'file') manifest.status = 'scanned';
        manifest = await store.saveKnowledgeManifest({ manifest, entries, expectedRevision: null });
        if (inspected.kind === 'file') return { manifest, entries, scanComplete: true };
      }
      if (
        manifest.baseId !== input.baseId ||
        manifest.rootPath !== inspected.approvedPath ||
        manifest.rootIdentity !== inspected.rootIdentity ||
        (input.recursive !== undefined && manifest.recursive !== input.recursive)
      )
        throw new KnowledgeSourceError('manifest-input-conflict');
      if (manifest.status === 'scanned') return { manifest, entries: [], scanComplete: true };
      const directory = manifest.pendingDirectories[0];
      if (directory === undefined) throw new KnowledgeSourceError('manifest-queue-invalid');
      const expectedRevision = manifest.revision;
      try {
        const cursor = manifest.directoryCursors[directory];
        const page = await scanKnowledgeDirectoryPage({
          approvedPath: inspected.approvedPath,
          rootIdentity: manifest.rootIdentity,
          relativeDirectory: directory,
          ...(cursor ? { cursor } : {}),
          ...(input.limit ? { limit: input.limit } : {}),
          signal,
        });
        const pendingDirectories = [...manifest.pendingDirectories];
        const directoryCursors = { ...manifest.directoryCursors };
        const entries: KnowledgeManifestEntry[] = page.entries.map((entry) => {
          if (
            entry.kind === 'directory' &&
            manifest!.recursive &&
            !pendingDirectories.includes(entry.relativePath)
          )
            pendingDirectories.push(entry.relativePath);
          return {
            entryId: stableId('kme', manifestId, entry.relativePath),
            manifestId,
            baseId: input.baseId,
            path: join(inspected.approvedPath, entry.relativePath),
            relativePath: entry.relativePath,
            identity: entry.identity ?? null,
            byteLength: entry.byteLength ?? null,
            format: entry.format ?? null,
            status:
              entry.kind === 'file' ? 'pending' : entry.kind === 'failed' ? 'failed' : 'excluded',
            reason:
              entry.reason ??
              (entry.kind === 'directory'
                ? manifest!.recursive
                  ? 'directory-traversal'
                  : 'non-recursive-directory'
                : null),
            versionId: null,
            updatedAt: now(),
          };
        });
        if (page.nextCursor) directoryCursors[directory] = page.nextCursor;
        else {
          pendingDirectories.shift();
          delete directoryCursors[directory];
        }
        manifest = {
          ...manifest,
          pendingDirectories,
          directoryCursors,
          revision: expectedRevision + 1,
          status: pendingDirectories.length ? 'scanning' : 'scanned',
          error: null,
          updatedAt: now(),
        };
        manifest = await store.saveKnowledgeManifest({ manifest, entries, expectedRevision });
        return { manifest, entries, scanComplete: manifest.status === 'scanned' };
      } catch (error) {
        manifest = {
          ...manifest,
          revision: expectedRevision + 1,
          status: signal.aborted ? 'interrupted' : 'failed',
          error: signal.aborted ? 'scan-interrupted' : sourceFailureCode(error),
          updatedAt: now(),
        };
        await store.saveKnowledgeManifest({ manifest, entries: [], expectedRevision });
        throw error;
      }
    },
    /** Bounded local work. Call again to import remaining pending entries. */
    async import(input: KnowledgeImportInput, signal: AbortSignal) {
      const manifest = await manifestFor(input.baseId, input.manifestId);
      const inspected = await inspectApprovedSource(input.approvedPath);
      if (
        inspected.approvedPath !== manifest.rootPath ||
        inspected.rootIdentity !== manifest.rootIdentity
      )
        throw new KnowledgeSourceError('root-changed');
      const limit = input.limit ?? 10;
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (input.entryIds?.length ?? 0) > 100
      )
        throw new KnowledgeSourceError('invalid-import-limit');
      if (input.sourceId && input.entryIds?.length !== 1)
        throw new KnowledgeSourceError('source-update-requires-one-entry');
      const updateSource = input.sourceId ? await store.getKnowledgeSource(input.sourceId) : null;
      if (
        input.sourceId &&
        (!updateSource || updateSource.baseId !== input.baseId || updateSource.status !== 'active')
      )
        throw new KnowledgeSourceError('source-update-denied');
      const selected: KnowledgeManifestEntry[] = [];
      let totalBytes = 0;
      function eligible(entry: KnowledgeManifestEntry, explicit = false) {
        return Boolean(
          entry.format &&
          entry.identity &&
          entry.byteLength !== null &&
          (entry.status === 'pending' ||
            entry.status === 'importing' ||
            (explicit && input.sourceId) ||
            (input.retryFailed &&
              (entry.status === 'failed' || (entry.status === 'imported' && entry.reason)))),
        );
      }
      async function* candidateEntries(explicitIds?: string[]) {
        if (explicitIds) {
          for (const entryId of explicitIds) {
            signal.throwIfAborted();
            const entry = await store.getKnowledgeManifestEntry(entryId);
            if (!entry || entry.manifestId !== manifest.manifestId || entry.baseId !== input.baseId)
              throw new KnowledgeSourceError('entry-not-found');
            yield entry;
          }
          return;
        }
        for (const status of [
          'pending',
          'importing',
          ...(input.retryFailed ? ['failed', 'imported'] : []),
        ] as KnowledgeManifestEntry['status'][]) {
          let cursor: string | undefined;
          do {
            signal.throwIfAborted();
            const page = await store.listKnowledgeManifestEntries({
              manifestId: manifest.manifestId,
              status,
              limit: 100,
              ...(cursor ? { cursor } : {}),
            });
            for (const entry of page.items) yield entry;
            cursor = page.nextCursor ?? undefined;
          } while (cursor);
        }
      }
      for await (const entry of candidateEntries(input.entryIds)) {
        if (!eligible(entry, Boolean(input.entryIds))) continue;
        if (totalBytes + entry.byteLength! > 500 * 1024 * 1024 || selected.length >= limit) break;
        selected.push(entry);
        totalBytes += entry.byteLength!;
      }
      const results = [];
      for (let entry of selected) {
        signal.throwIfAborted();
        const sourceId = updateSource?.sourceId ?? stableId('ksr', entry.manifestId, entry.entryId);
        const versionId = input.sourceId
          ? stableId('ksv', entry.entryId, entry.identity!, sourceId)
          : (entry.versionId ?? stableId('ksv', entry.entryId, entry.identity!));
        entry = await store.saveKnowledgeManifestEntry({
          ...entry,
          versionId,
          status: 'importing',
          reason: null,
          updatedAt: now(),
        });
        let sealed = false;
        try {
          const previous = await store.getKnowledgeSourceVersion(versionId);
          if (previous?.status !== 'sealed') {
            await store.beginKnowledgeSource({
              source: updateSource
                ? { ...updateSource, name: basename(entry.path), updatedAt: now() }
                : {
                    sourceId,
                    baseId: entry.baseId,
                    name: basename(entry.path),
                    currentVersionId: null,
                    status: 'active',
                    createdAt: now(),
                    updatedAt: now(),
                  },
              version: {
                versionId,
                sourceId,
                baseId: entry.baseId,
                format: entry.format!,
                byteLength: entry.byteLength!,
                hash: '',
                status: 'staging',
                operationKey: `${entry.manifestId}:${entry.entryId}:${sourceId}`,
                fingerprint: stableId('kfp', entry.path, entry.identity!, sourceId),
                originalPath: entry.path,
                createdAt: now(),
                sealedAt: null,
                error: null,
              },
            });
            const copied = await copyKnowledgeSource({
              approvedPath: inspected.approvedPath,
              rootIdentity: manifest.rootIdentity,
              relativePath: entry.relativePath,
              expectedIdentity: entry.identity!,
              signal,
              onChunk: async (bytes, ordinal) =>
                store.writeKnowledgeSourceBytes({ versionId, ordinal, bytes }),
            });
            signal.throwIfAborted();
            await store.sealKnowledgeSource({ versionId, hash: copied.sha256, now: now() });
          }
          sealed = true;
          const extraction = await extract(entry, signal);
          entry = await store.saveKnowledgeManifestEntry({
            ...entry,
            status: 'imported',
            reason: extraction.status === 'complete' ? null : extraction.limitations.join(';'),
            updatedAt: now(),
          });
          results.push({
            entryId: entry.entryId,
            versionId,
            status: entry.status,
            extractionId: extraction.extractionId,
            extractionStatus: extraction.status,
            reason: entry.reason,
          });
        } catch (error) {
          const reason = signal.aborted ? 'import-interrupted' : sourceFailureCode(error);
          if (!sealed) await store.failKnowledgeSource({ versionId, error: reason, now: now() });
          entry = await store.saveKnowledgeManifestEntry({
            ...entry,
            status: sealed ? 'imported' : signal.aborted ? 'pending' : 'failed',
            reason,
            updatedAt: now(),
          });
          if (signal.aborted) throw error;
          results.push({ entryId: entry.entryId, versionId, status: entry.status, reason });
        }
      }
      let hasPending = false;
      for await (const entry of candidateEntries()) {
        if (eligible(entry)) {
          hasPending = true;
          break;
        }
      }
      return {
        manifestId: manifest.manifestId,
        results,
        hasPending,
        scanComplete: manifest.status === 'scanned',
      };
    },
    async status(input: { baseId: string; manifestId: string; cursor?: string; limit?: number }) {
      const manifest = await manifestFor(input.baseId, input.manifestId);
      const entries = await store.listKnowledgeManifestEntries({
        manifestId: manifest.manifestId,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
      });
      return { manifest, ...entries, scanComplete: manifest.status === 'scanned' };
    },
    async extract(
      input: { baseId: string; manifestId: string; entryId: string },
      signal: AbortSignal,
    ) {
      await manifestFor(input.baseId, input.manifestId);
      const entry = await store.getKnowledgeManifestEntry(input.entryId);
      if (
        entry?.manifestId === input.manifestId &&
        entry.baseId === input.baseId &&
        entry.versionId
      )
        return extract(entry, signal);
      throw new KnowledgeSourceError('entry-not-found');
    },
  };
}
