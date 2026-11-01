import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';
import {
  characterDeclaredFiles,
  characterExampleFiles,
} from '../../shared/contracts/character-library.ts';
import {
  characterMarketCatalogSchema,
  characterMarketCommunitySchema,
  characterMarketCommentsSchema,
  characterMarketLikesSchema,
  type CharacterMarketLikesInput,
  type CharacterMarketCommentsInput,
  characterMarketInstallSchema,
  type CharacterMarketInstall,
} from '../../shared/contracts/character-market.ts';
import {
  CHARACTER_CARD_MAX_BYTES,
  inspectCharacterFiles,
  readCharacterArchive,
} from '../../infrastructure/filesystem/character-card.ts';
import type { createCharacterLibraryService } from './character-library-service.ts';
import type { createCharacterWorkService } from './character-work-service.ts';

const ROOT = 'https://raw.githubusercontent.com/Playa-0v0/LimeA-Characters/main/';
const CATALOG_LIMIT = 1024 * 1024;
const TIMEOUT = 20_000;

type Library = Pick<ReturnType<typeof createCharacterLibraryService>, 'request' | 'importNewBytes'>;
/** 只把 http(s) 地址交给系统浏览器，避免角色卡携带其他协议的链接。 */
function authorHomepage(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}
export function createCharacterMarketService(options: {
  library: Library;
  fetch?: typeof fetch;
  works?: ReturnType<typeof createCharacterWorkService>;
}) {
  const fetcher = options.fetch ?? fetch;
  async function readResponse(response: Response, maxBytes: number): Promise<Buffer> {
    if (!response.ok || !response.body) throw new Error(`角色商店请求失败 (${response.status})`);
    if (Number(response.headers.get('content-length')) > maxBytes)
      throw new Error('角色商店文件超过大小限制');
    const chunks: Buffer[] = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new Error('角色商店文件超过大小限制');
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks);
  }
  async function download(
    path: string,
    maxBytes: number,
    missingIsEmpty = false,
  ): Promise<Buffer | null> {
    const response = await fetcher(new URL(path, ROOT), {
      signal: AbortSignal.timeout(TIMEOUT),
      redirect: 'error',
    });
    if (response.status === 404 && missingIsEmpty) return null;
    return readResponse(response, maxBytes);
  }
  const githubComments = z
    .array(
      z.object({
        id: z.number().int().positive(),
        user: z.object({ login: z.string().max(100) }).nullable(),
        body_text: z.string().max(65536).nullable().optional(),
        created_at: z
          .string()
          .max(64)
          .refine((value) => !Number.isNaN(Date.parse(value))),
      }),
    )
    .max(20);
  const commentCache = new Map<
    string,
    {
      expires: number;
      value: import('../../shared/contracts/character-market.ts').CharacterMarketComments;
    }
  >();
  const likeCache = new Map<number, { expires: number; count: number }>();
  async function catalog() {
    const bytes = await download('catalog.json', CATALOG_LIMIT, true);
    if (!bytes) return { version: 1 as const, works: [] };
    return characterMarketCatalogSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
  }
  async function issueFor(characterId: string): Promise<number | null> {
    const bytes = await download('community.json', CATALOG_LIMIT, true);
    if (!bytes) return null;
    const index = characterMarketCommunitySchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
    return Object.hasOwn(index.issues, characterId) ? (index.issues[characterId] ?? null) : null;
  }
  async function card(raw: CharacterMarketInstall) {
    const input = characterMarketInstallSchema.parse(raw);
    const data = await catalog();
    const item = data.works
      .find((work) => work.id === input.workId)
      ?.characters.find((character) => character.id === input.characterId);
    if (!item || item.sha256 !== input.sha256) throw new Error('商店内容已变化，请刷新后重试');
    const bytes = await download(item.archive, CHARACTER_CARD_MAX_BYTES);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== item.sha256)
      throw new Error('角色卡校验失败，请刷新后重试');
    const inspected = await inspectCharacterFiles(await readCharacterArchive(bytes));
    if (inspected.manifest.id !== item.id || inspected.manifest.name !== item.name)
      throw new Error('角色卡与商店清单不一致');
    return { bytes, inspected, item };
  }
  return {
    async list() {
      const [data, local, registry] = await Promise.all([
        catalog(),
        options.library.request({ type: 'list' }),
        options.works?.registry(true),
      ]);
      const installed = new Set(local.map((item) => item.characterId));
      return data.works
        .filter((work) => work.characters.length)
        .map((work) => ({
          id: work.id,
          name: work.name,
          ...(registry?.works.find((item) => item.id === work.id)?.icon
            ? { iconSha256: registry.works.find((item) => item.id === work.id)!.icon!.sha256 }
            : {}),
          characters: work.characters.map(({ id, name, description, sha256, cover }) => ({
            id,
            name,
            description,
            sha256,
            ...(cover ? { coverSha256: cover.sha256 } : {}),
            installed: installed.has(
              `card:${createHash('sha256').update(id).digest('hex').slice(0, 32)}`,
            ),
          })),
        }));
    },
    async likes(raw: CharacterMarketLikesInput) {
      const input = characterMarketLikesSchema.parse(raw);
      const data = await catalog();
      const item = data.works
        .find((work) => work.id === input.workId)
        ?.characters.find((character) => character.id === input.characterId);
      if (!item || item.sha256 !== input.sha256) throw new Error('商店内容已变化，请刷新后重试');
      const issueNumber = await issueFor(item.id);
      if (!issueNumber) return null;
      const cached = likeCache.get(issueNumber);
      if (!input.refresh && cached && cached.expires > Date.now())
        return { issueNumber, count: cached.count };
      const url = new URL(
        `https://api.github.com/repos/Playa-0v0/LimeA-Characters/issues/${issueNumber}`,
      );
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(TIMEOUT),
        redirect: 'error',
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'LimeA' },
      });
      const bytes = await readResponse(response, CATALOG_LIMIT);
      const issue = z
        .object({
          number: z.number().int().positive(),
          pull_request: z.unknown().optional(),
          reactions: z.object({ '+1': z.number().int().nonnegative() }),
        })
        .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (issue.number !== issueNumber || issue.pull_request !== undefined)
        throw new Error('角色议题无效');
      if (likeCache.size >= 50) likeCache.delete(likeCache.keys().next().value!);
      likeCache.set(issueNumber, { expires: Date.now() + 60_000, count: issue.reactions['+1'] });
      return { issueNumber, count: issue.reactions['+1'] };
    },
    async comments(raw: CharacterMarketCommentsInput) {
      const input = characterMarketCommentsSchema.parse(raw);
      const data = await catalog();
      const item = data.works
        .find((work) => work.id === input.workId)
        ?.characters.find((character) => character.id === input.characterId);
      if (!item || item.sha256 !== input.sha256) throw new Error('商店内容已变化，请刷新后重试');
      const issueNumber = await issueFor(item.id);
      if (!issueNumber)
        return { configured: false, issueNumber: null, comments: [], hasNext: false };
      const key = `${issueNumber}:${input.page}`;
      const cached = commentCache.get(key);
      if (cached && cached.expires > Date.now()) return cached.value;
      const url = new URL(
        `https://api.github.com/repos/Playa-0v0/LimeA-Characters/issues/${issueNumber}/comments`,
      );
      url.searchParams.set('per_page', '20');
      url.searchParams.set('page', String(input.page));
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(TIMEOUT),
        redirect: 'error',
        headers: { accept: 'application/vnd.github.text+json', 'user-agent': 'LimeA' },
      });
      const bytes = await readResponse(response, 4 * 1024 * 1024);
      const comments = githubComments.parse(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      );
      const value = {
        configured: true,
        issueNumber,
        comments: comments.map((comment) => ({
          id: comment.id,
          author: comment.user?.login ?? null,
          text: comment.body_text ?? '',
          createdAt: comment.created_at,
        })),
        hasNext:
          input.page < 1000 &&
          /(?:^|,)\s*<[^>]+>;\s*rel="next"/.test(response.headers.get('link') ?? ''),
      };
      if (commentCache.size >= 50) commentCache.delete(commentCache.keys().next().value!);
      commentCache.set(key, { expires: Date.now() + 60_000, value });
      return value;
    },
    async detail(raw: CharacterMarketInstall) {
      const { inspected, item } = await card(raw);
      const { manifest, summary, runtime } = inspected;
      // 议题映射不可用时仍显示角色资料；评论区会单独提示读取失败。
      const issueNumber = await issueFor(item.id).catch(() => null);
      return {
        name: manifest.name,
        description: manifest.description,
        version: manifest.version,
        issueNumber,
        author: manifest.author?.name ?? null,
        authorUrl: authorHomepage(manifest.author?.url),
        tags: manifest.tags,
        worldbookEntryCount: runtime.worldbook.length,
        worldbookFileCount: characterDeclaredFiles(manifest).filter(
          (file) => file.role === 'worldbook',
        ).length,
        exampleFileCount:
          characterExampleFiles(manifest).length +
          manifest.files.filter((file) => file.role === 'voiceExamples').length,
        avatar: summary.avatar?.kind === 'image' ? summary.avatar.dataUrl : null,
        cover: summary.cover,
      };
    },
    async cover(raw: CharacterMarketInstall) {
      const input = characterMarketInstallSchema.parse(raw);
      const data = await catalog();
      const item = data.works
        .find((work) => work.id === input.workId)
        ?.characters.find((character) => character.id === input.characterId);
      if (!item?.cover || item.cover.sha256 !== input.sha256) return null;
      const bytes = await download(item.cover.path, 1024 * 1024);
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== item.cover.sha256)
        return null;
      const image = sharp(bytes, { limitInputPixels: 32 * 1024 * 1024, animated: false });
      const metadata = await image.metadata();
      if (metadata.format !== 'webp' || (metadata.pages ?? 1) > 1) return null;
      const preview = await image
        .rotate()
        .resize(240, 320, { fit: 'cover' })
        .webp({ quality: 82 })
        .toBuffer();
      return `data:image/webp;base64,${preview.toString('base64')}`;
    },
    async install(raw: CharacterMarketInstall) {
      const { bytes } = await card(raw);
      return options.library.importNewBytes(bytes);
    },
  };
}
