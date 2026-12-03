import { createHash } from 'node:crypto';
import { z } from 'zod';
import { readBoundedResponse } from '../../infrastructure/web/bounded-response.ts';
import { abortable } from '../../shared/abortable.ts';
import { announcementNoticeRevisionSchema } from '../../shared/contracts/announcements.ts';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import type { AnnouncementSources } from './announcement-sources.ts';

export const announcementManifestMaxBytes = 4 * 1024;
export const announcementDocumentMaxBytes = 64 * 1024;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const announcementManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    revision: z.number().int().positive(),
    noticeRevision: announcementNoticeRevisionSchema,
    sha256: z.strictObject({ 'zh-CN': sha256Schema, 'en-US': sha256Schema }),
  })
  .refine((manifest) => manifest.noticeRevision <= manifest.revision);

export type AnnouncementManifest = z.infer<typeof announcementManifestSchema>;

interface AnnouncementDocument {
  bytes: Buffer;
  markdown: string;
}

export interface AnnouncementFeed {
  manifest: AnnouncementManifest;
  documents: { 'zh-CN': AnnouncementDocument; 'en-US': AnnouncementDocument };
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function parseAnnouncementManifest(bytes: Uint8Array): AnnouncementManifest {
  if (bytes.byteLength > announcementManifestMaxBytes) throw new Error('公告清单超过大小上限');
  return announcementManifestSchema.parse(JSON.parse(utf8Decoder.decode(bytes)));
}

export function getAnnouncementDocumentSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function parseAnnouncementDocument(bytes: Buffer, sha256: string): AnnouncementDocument {
  if (bytes.byteLength > announcementDocumentMaxBytes) throw new Error('公告正文超过大小上限');
  if (getAnnouncementDocumentSha256(bytes) !== sha256) throw new Error('公告正文哈希不符');
  return { bytes, markdown: utf8Decoder.decode(bytes) };
}

export function isCurrentAnnouncementManifest(
  manifest: AnnouncementManifest,
  cached: AnnouncementManifest | undefined,
): boolean {
  if (!cached) return true;
  if (manifest.revision < cached.revision) return false;
  if (
    manifest.revision === cached.revision &&
    (manifest.noticeRevision !== cached.noticeRevision ||
      manifest.sha256['zh-CN'] !== cached.sha256['zh-CN'] ||
      manifest.sha256['en-US'] !== cached.sha256['en-US'])
  )
    throw new Error('公告清单版本相同但内容不一致');
  if (manifest.noticeRevision < cached.noticeRevision) throw new Error('公告未读版本倒退');
  return true;
}

export async function fetchAnnouncementFeed(options: {
  source: CharacterMarketSource;
  location: NonNullable<AnnouncementSources[CharacterMarketSource]>;
  previous: AnnouncementFeed | undefined;
  signal: AbortSignal;
  fetcher: typeof fetch;
}): Promise<AnnouncementFeed | undefined> {
  const {
    source,
    location: { repository, ref },
    previous,
    signal,
    fetcher,
  } = options;
  const baseUrl =
    source === 'github'
      ? `https://raw.githubusercontent.com/${repository}/refs/heads/${ref}/announcements/`
      : `https://raw.gitcode.com/${repository}/raw/${ref}/announcements/`;

  async function getBytes(file: 'manifest.json' | 'zh-CN.md' | 'en-US.md', maxBytes: number) {
    signal.throwIfAborted();
    const response = await abortable(
      fetcher(new URL(file, baseUrl), {
        signal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      }),
      signal,
    );
    if (signal.aborted || response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
      throw new Error(`公告文件响应 ${response.status}`);
    }
    // 空 Markdown 文件可合法发布，空清单仍会在解析时被拒绝。
    if (!response.body) return Buffer.alloc(0);
    return abortable(readBoundedResponse(response, maxBytes, '公告文件'), signal);
  }

  const manifest = parseAnnouncementManifest(
    await getBytes('manifest.json', announcementManifestMaxBytes),
  );
  if (!isCurrentAnnouncementManifest(manifest, previous?.manifest)) return undefined;

  async function getDocument(locale: 'zh-CN' | 'en-US') {
    const digest = manifest.sha256[locale];
    if (previous?.manifest.sha256[locale] === digest) return previous.documents[locale];
    return parseAnnouncementDocument(
      await getBytes(`${locale}.md`, announcementDocumentMaxBytes),
      digest,
    );
  }

  const [zh, en] = await Promise.all([getDocument('zh-CN'), getDocument('en-US')]);
  signal.throwIfAborted();
  return { manifest, documents: { 'zh-CN': zh, 'en-US': en } };
}
