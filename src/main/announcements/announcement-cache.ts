import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { announcementNoticeRevisionSchema } from '../../shared/contracts/announcements.ts';
import { characterMarketSourceSchema } from '../../shared/contracts/character-market.ts';
import {
  announcementDocumentMaxBytes,
  announcementManifestSchema,
  parseAnnouncementDocument,
  type AnnouncementFeed,
} from './announcement-feed.ts';

const maxEncodedDocumentLength = 4 * Math.ceil(announcementDocumentMaxBytes / 3);
const maxCacheBytes = 2 * maxEncodedDocumentLength + 4 * 1024;
const cacheSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    source: characterMarketSourceSchema,
    manifest: announcementManifestSchema,
    documents: z.strictObject({
      'zh-CN': z.string().max(maxEncodedDocumentLength),
      'en-US': z.string().max(maxEncodedDocumentLength),
    }),
    fetchedAt: z.iso.datetime(),
    lastReadNoticeRevision: announcementNoticeRevisionSchema,
  })
  .refine((entry) => entry.lastReadNoticeRevision <= entry.manifest.noticeRevision);

export interface AnnouncementCacheEntry extends AnnouncementFeed {
  source: z.infer<typeof characterMarketSourceSchema>;
  fetchedAt: string;
  lastReadNoticeRevision: number;
}

export interface AnnouncementCache {
  read(): Promise<AnnouncementCacheEntry | null>;
  write(entry: AnnouncementCacheEntry): Promise<void>;
}

function decodeDocument(encoded: string, digest: string) {
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw new Error('公告缓存正文编码无效');
  return parseAnnouncementDocument(bytes, digest);
}

// 主进程公告服务负责串行提交刷新与已读；每次写盘原子替换完整快照。
export function createAnnouncementCache({ filePath }: { filePath: string }): AnnouncementCache {
  return {
    async read() {
      let bytes: Buffer;
      try {
        bytes = await readFile(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
      if (bytes.byteLength > maxCacheBytes) throw new Error('公告缓存超过大小上限');
      const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const { source, manifest, documents, fetchedAt, lastReadNoticeRevision } = cacheSchema.parse(
        JSON.parse(json),
      );
      return {
        source,
        manifest,
        documents: {
          'zh-CN': decodeDocument(documents['zh-CN'], manifest.sha256['zh-CN']),
          'en-US': decodeDocument(documents['en-US'], manifest.sha256['en-US']),
        },
        fetchedAt,
        lastReadNoticeRevision,
      };
    },
    async write({ source, manifest, documents, fetchedAt, lastReadNoticeRevision }) {
      const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
      try {
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(
          temporaryPath,
          JSON.stringify({
            schemaVersion: 1,
            source,
            manifest,
            documents: {
              'zh-CN': documents['zh-CN'].bytes.toString('base64'),
              'en-US': documents['en-US'].bytes.toString('base64'),
            },
            fetchedAt,
            lastReadNoticeRevision,
          }),
          { encoding: 'utf8', mode: 0o600 },
        );
        await rename(temporaryPath, filePath);
      } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => {});
        throw new Error('无法保存公告缓存', { cause: error });
      }
    },
  };
}
