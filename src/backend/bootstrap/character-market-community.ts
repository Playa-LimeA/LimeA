import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LRUCache } from 'lru-cache';
import { z } from 'zod';
import type {
  CharacterMarketComments,
  CharacterMarketLikes,
  CharacterMarketProblem,
} from '../../shared/contracts/character-market.ts';
import {
  characterMarketInstallSchema,
  type CharacterMarketInstall,
} from '../../shared/contracts/character-market.ts';
import { readMarketBody } from './character-market-http.ts';

const FRESH_MS = 5 * 60_000;
const RETAIN_MS = 24 * 60 * 60_000;
const REFRESH_MIN_MS = 30_000;
const MAX_BYTES = 8 * 1024 * 1024;
const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const issueId = z.number().int().positive().max(2147483647);
const selectionSchema = characterMarketInstallSchema.extend({
  issueNumber: issueId.nullable(),
  fetchedAt: timestamp,
});
type Selection = z.infer<typeof selectionSchema>;
const comment = z.object({
  id: z.number().int().positive(),
  author: z.string().max(100).nullable(),
  text: z.string().max(65536),
  createdAt: z
    .string()
    .max(64)
    .refine((value) => !Number.isNaN(Date.parse(value))),
});
const entrySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('likes'),
    issueNumber: issueId,
    count: z.number().int().nonnegative(),
    fetchedAt: timestamp,
  }),
  z.object({
    kind: z.literal('comments'),
    issueNumber: issueId,
    page: z.number().int().min(1).max(1000),
    comments: z.array(comment).max(20),
    hasNext: z.boolean(),
    fetchedAt: timestamp,
  }),
]);
type Entry = z.infer<typeof entrySchema>;
type Request =
  { kind: 'likes'; issueNumber: number } | { kind: 'comments'; issueNumber: number; page: number };
const keyFor = (value: Request) =>
  value.kind === 'likes'
    ? `likes:${value.issueNumber}`
    : `comments:${value.issueNumber}:${value.page}`;
class CommunityError extends Error {
  readonly problem: CharacterMarketProblem;
  constructor(problem: CharacterMarketProblem) {
    super(problem.kind);
    this.problem = problem;
  }
}

export class CharacterMarketSelectionChanged extends Error {
  constructor() {
    super('商店内容已变化，请刷新后重试');
  }
}

/** 仅负责固定角色仓库的只读社区数据；缓存淘汰与同键请求合并由 lru-cache 提供。 */
export function createCharacterMarketCommunity(options: {
  fetch?: typeof fetch;
  now?: () => number;
  cacheDirectory?: string;
}) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let blockedUntil = 0;
  let limitStreak = 0;
  let loaded: Promise<void> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let writes = Promise.resolve();
  const cache = new LRUCache<string, Entry, { request: Request }>({
    max: 100,
    maxSize: MAX_BYTES,
    sizeCalculation: (value) => Buffer.byteLength(JSON.stringify(value)),
    noDeleteOnFetchRejection: true,
    fetchMethod: (_key, _previous, { context }) => {
      // 不同议题也串行，上一请求发现限流后，后续请求直接使用同一冷却时间。
      const request = queue.then(() => download(context.request));
      queue = request.catch(() => {});
      return request;
    },
  });
  const selections = new LRUCache<
    string,
    Selection,
    { input: CharacterMarketInstall; resolve: () => Promise<number | null> }
  >({
    max: 500,
    noDeleteOnFetchRejection: true,
    fetchMethod: async (_key, _previous, { context }) => ({
      workId: context.input.workId,
      characterId: context.input.characterId,
      sha256: context.input.sha256,
      issueNumber: await context.resolve(),
      fetchedAt: now(),
    }),
  });
  const selectionKey = (input: CharacterMarketInstall) =>
    `${input.workId}:${input.characterId}:${input.sha256}`;
  async function load() {
    if (!options.cacheDirectory) return;
    try {
      const path = join(options.cacheDirectory, 'community-cache.json');
      if ((await stat(path)).size > MAX_BYTES + 512_000) return;
      const bytes = await readFile(path);
      if (bytes.length > MAX_BYTES + 512_000) return;
      const saved = z
        .object({
          version: z.literal(1),
          blockedUntil: timestamp,
          entries: z.array(entrySchema).max(100),
          selections: z.array(selectionSchema).max(500).default([]),
        })
        .parse(JSON.parse(bytes.toString('utf8')));
      blockedUntil = saved.blockedUntil;
      for (const entry of saved.entries) {
        if (entry.fetchedAt <= now() && now() - entry.fetchedAt < RETAIN_MS)
          cache.set(keyFor(entry), entry);
      }
      for (const selection of saved.selections) {
        if (selection.fetchedAt <= now() && now() - selection.fetchedAt < RETAIN_MS)
          selections.set(selectionKey(selection), selection);
      }
    } catch {
      // 可丢弃的公开数据缓存；损坏或不可读时重新获取，不影响角色库。
    }
  }
  function persist() {
    if (!options.cacheDirectory) return Promise.resolve();
    const directory = options.cacheDirectory;
    writes = writes.then(async () => {
      const temporary = join(directory, `${randomUUID()}.tmp`);
      try {
        const entries = cache
          .dump()
          .map(([, entry]) => entry.value)
          .filter((entry) => now() - entry.fetchedAt < RETAIN_MS);
        await mkdir(directory, { recursive: true });
        const savedSelections = selections
          .dump()
          .map(([, entry]) => entry.value)
          .filter((entry) => now() - entry.fetchedAt < RETAIN_MS);
        await writeFile(
          temporary,
          JSON.stringify({ version: 1, blockedUntil, entries, selections: savedSelections }),
        );
        await rename(temporary, join(directory, 'community-cache.json'));
      } catch {
        // 缓存写失败不阻断读取。
      } finally {
        await unlink(temporary).catch(() => {});
      }
    });
    return writes;
  }
  function rateReset(response: Response): number {
    const raw = response.headers.get('retry-after');
    const seconds = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
    const retryAt = Number.isFinite(seconds) ? now() + seconds * 1000 : raw ? Date.parse(raw) : NaN;
    const reset =
      response.headers.get('x-ratelimit-remaining') === '0'
        ? Number(response.headers.get('x-ratelimit-reset')) * 1000
        : NaN;
    const candidates = [retryAt, reset].filter(
      (value) => Number.isFinite(value) && value > now() && value <= 8_640_000_000_000_000,
    );
    return candidates.length
      ? Math.max(...candidates)
      : now() + Math.min(60 * 60_000, 60_000 * 2 ** Math.min(limitStreak, 6));
  }
  async function download(request: Request): Promise<Entry> {
    if (now() < blockedUntil)
      throw new CommunityError({ kind: 'rate-limit', retryAt: blockedUntil });
    const url = new URL(
      `https://api.github.com/repos/Playa-0v0/LimeA-Characters/issues/${request.issueNumber}${request.kind === 'comments' ? '/comments' : ''}`,
    );
    if (request.kind === 'comments') {
      url.searchParams.set('per_page', '20');
      url.searchParams.set('page', String(request.page));
    }
    let response: Response;
    try {
      response = await fetcher(url, {
        signal: AbortSignal.timeout(20_000),
        redirect: 'error',
        headers: {
          accept:
            request.kind === 'comments'
              ? 'application/vnd.github.text+json'
              : 'application/vnd.github+json',
          'user-agent': 'LimeA',
        },
      });
    } catch {
      throw new CommunityError({ kind: 'network' });
    }
    if (!response.ok) {
      const body = await readMarketBody(response, 64_000).catch(() => Buffer.alloc(0));
      let message = '';
      try {
        const value: unknown = JSON.parse(body.toString('utf8'));
        message = z.object({ message: z.string() }).parse(value).message;
      } catch {
        /* 错误正文可缺失。 */
      }
      if (
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get('x-ratelimit-remaining') === '0' ||
            response.headers.has('retry-after') ||
            /(?:secondary|api) rate limit/i.test(message)))
      ) {
        blockedUntil = Math.max(blockedUntil, rateReset(response));
        limitStreak++;
        await persist();
        throw new CommunityError({ kind: 'rate-limit', retryAt: blockedUntil });
      }
      throw new CommunityError({ kind: 'http', status: response.status });
    }
    limitStreak = 0;
    if (response.headers.get('x-ratelimit-remaining') === '0') {
      blockedUntil = Math.max(blockedUntil, rateReset(response));
      await persist();
    }
    try {
      const bytes = await readMarketBody(response, 4 * 1024 * 1024);
      const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (request.kind === 'likes') {
        const issue = z
          .object({
            number: z.literal(request.issueNumber),
            pull_request: z.never().optional(),
            reactions: z.object({ '+1': z.number().int().nonnegative() }),
          })
          .parse(raw);
        return { ...request, count: issue.reactions['+1'], fetchedAt: now() };
      }
      const rows = z
        .array(
          z.object({
            id: comment.shape.id,
            user: z.object({ login: z.string().max(100) }).nullable(),
            body_text: z.string().max(65536).nullable().optional(),
            created_at: comment.shape.createdAt,
          }),
        )
        .max(20)
        .parse(raw);
      return {
        ...request,
        fetchedAt: now(),
        comments: rows.map((row) => ({
          id: row.id,
          author: row.user?.login ?? null,
          text: row.body_text ?? '',
          createdAt: row.created_at,
        })),
        hasNext:
          request.page < 1000 &&
          /(?:^|,)\s*<[^>]+>;\s*rel="next"/.test(response.headers.get('link') ?? ''),
      };
    } catch (error) {
      throw new CommunityError({
        kind:
          error instanceof Error && ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)
            ? 'network'
            : 'invalid-response',
      });
    }
  }
  async function read(
    request: Request,
    refresh = false,
  ): Promise<{ entry?: Entry; problem?: CharacterMarketProblem; cachedAt?: number }> {
    loaded ??= load();
    await loaded;
    const key = keyFor(request);
    let previous = cache.get(key);
    if (previous && (previous.fetchedAt > now() || now() - previous.fetchedAt >= RETAIN_MS)) {
      cache.delete(key);
      previous = undefined;
    }
    if (previous && now() - previous.fetchedAt < (refresh ? REFRESH_MIN_MS : FRESH_MS))
      return { entry: previous };
    try {
      const entry = await cache.fetch(key, { forceRefresh: true, context: { request } });
      if (!entry) throw new CommunityError({ kind: 'invalid-response' });
      await persist();
      return { entry };
    } catch (error) {
      return {
        ...(previous ? { entry: previous, cachedAt: previous.fetchedAt } : {}),
        problem: error instanceof CommunityError ? error.problem : { kind: 'invalid-response' },
      };
    }
  }
  return {
    async resolveIssue(
      input: CharacterMarketInstall,
      resolve: () => Promise<number | null>,
    ): Promise<number | null> {
      loaded ??= load();
      await loaded;
      const key = selectionKey(input);
      const previous = selections.get(key);
      const age = previous ? now() - previous.fetchedAt : Infinity;
      if (previous && age >= 0 && age < 60_000) return previous.issueNumber;
      try {
        const selected = await selections.fetch(key, {
          forceRefresh: true,
          context: { input, resolve },
        });
        if (!selected) throw new Error('角色议题映射不可用');
        await persist();
        return selected.issueNumber;
      } catch (error) {
        if (error instanceof CharacterMarketSelectionChanged) {
          selections.delete(key);
          await persist();
        } else if (previous && age >= 0 && age < RETAIN_MS) {
          // 只读社区展示可使用此前通过清单校验的映射；安装和角色卡读取不经过此缓存。
          return previous.issueNumber;
        }
        throw error;
      }
    },
    async likes(
      issueNumber: number,
      refresh = false,
    ): Promise<Exclude<CharacterMarketLikes, null>> {
      const { entry, ...feedback } = await read({ kind: 'likes', issueNumber }, refresh);
      return { issueNumber, count: entry?.kind === 'likes' ? entry.count : null, ...feedback };
    },
    async comments(issueNumber: number, page: number): Promise<CharacterMarketComments> {
      const { entry, ...feedback } = await read({ kind: 'comments', issueNumber, page });
      return {
        configured: true,
        issueNumber,
        comments:
          entry?.kind === 'comments'
            ? entry.comments.map((row) => ({ ...row, author: row.author ?? null }))
            : [],
        hasNext: entry?.kind === 'comments' ? entry.hasNext : false,
        ...feedback,
      };
    },
  };
}
