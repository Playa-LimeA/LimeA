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
  CHARACTER_MARKET_API,
  characterMarketInstallSchema,
  characterMarketSourceSchema,
  type CharacterMarketInstall,
  type CharacterMarketSource,
} from '../../shared/contracts/character-market.ts';
import { readMarketBody } from './character-market-http.ts';

const FRESH_MS = 5 * 60_000;
const RETAIN_MS = 24 * 60 * 60_000;
const REFRESH_MIN_MS = 30_000;
const MAX_BYTES = 8 * 1024 * 1024;
const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const issueId = z.number().int().positive().max(2147483647);
const selectionSchema = characterMarketInstallSchema.extend({
  source: characterMarketSourceSchema.default('github'),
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
  const redirects = new LRUCache<string, string>({ max: 100, ttl: RETAIN_MS });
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
    {
      input: CharacterMarketInstall;
      resolve: () => Promise<number | null>;
      source: CharacterMarketSource;
    }
  >({
    max: 500,
    noDeleteOnFetchRejection: true,
    fetchMethod: async (_key, _previous, { context }) => ({
      workId: context.input.workId,
      characterId: context.input.characterId,
      sha256: context.input.sha256,
      source: context.source,
      issueNumber: await context.resolve(),
      fetchedAt: now(),
    }),
  });
  const selectionKey = (input: CharacterMarketInstall, source: CharacterMarketSource) =>
    `${source}:${input.workId}:${input.characterId}:${input.sha256}`;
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
          selections.set(selectionKey(selection, selection.source), selection);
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
  function networkProblem(error: unknown): CharacterMarketProblem {
    // 只向界面传递错误代码，不包含请求头、响应正文或底层连接地址。
    const codes: string[] = [];
    const visit = (value: unknown, depth: number): void => {
      if (!value || typeof value !== 'object' || depth > 3) return;
      const item = value as { code?: unknown; name?: unknown; cause?: unknown; errors?: unknown };
      if (typeof item.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(item.code))
        codes.push(item.code);
      if (item.name === 'TimeoutError' || item.name === 'AbortError') codes.push(item.name);
      visit(item.cause, depth + 1);
      if (Array.isArray(item.errors))
        for (const child of item.errors.slice(0, 4)) visit(child, depth + 1);
    };
    visit(error, 0);
    return { kind: 'network', ...(codes.length ? { codes: [...new Set(codes)].slice(0, 4) } : {}) };
  }
  async function requestCommunity(url: URL, headers: HeadersInit): Promise<Response> {
    const signal = AbortSignal.timeout(20_000);
    let current = new URL(redirects.get(url.href) ?? url.href);
    const visited = new Set([current.href]);
    let permanent = true;
    for (let count = 0; ; count++) {
      let response: Response;
      try {
        response = await fetcher(current, { signal, redirect: 'manual', headers });
      } catch (error) {
        throw new CommunityError(networkProblem(error));
      }
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel().catch(() => {});
      if (response.headers.get('x-ratelimit-remaining') === '0') {
        blockedUntil = Math.max(blockedUntil, rateReset(response));
        await persist();
        throw new CommunityError({ kind: 'rate-limit', retryAt: blockedUntil });
      }
      const location = response.headers.get('location');
      const next = location ? URL.parse(location, current) : null;
      if (
        !next ||
        next.origin !== url.origin ||
        next.username ||
        next.password ||
        count >= 5 ||
        visited.has(next.href)
      ) {
        redirects.delete(url.href);
        throw new CommunityError({ kind: 'http', status: response.status });
      }
      // 仓库迁移的永久地址可复用；临时跳转不改变下一次请求的起点。
      permanent &&= response.status === 301 || response.status === 308;
      if (permanent) redirects.set(url.href, next.href);
      visited.add(next.href);
      current = next;
    }
  }
  async function download(request: Request): Promise<Entry> {
    if (now() < blockedUntil)
      throw new CommunityError({ kind: 'rate-limit', retryAt: blockedUntil });
    const url = new URL(
      `${CHARACTER_MARKET_API}/issues/${request.issueNumber}${request.kind === 'comments' ? '/comments' : ''}`,
    );
    if (request.kind === 'comments') {
      url.searchParams.set('per_page', '20');
      url.searchParams.set('page', String(request.page));
    }
    const response = await requestCommunity(url, {
      accept:
        request.kind === 'comments'
          ? 'application/vnd.github.text+json'
          : 'application/vnd.github+json',
      'user-agent': 'LimeA',
    });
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
    let bytes: Buffer;
    try {
      bytes = await readMarketBody(response, 4 * 1024 * 1024);
    } catch (error) {
      throw new CommunityError(
        error instanceof Error && ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)
          ? networkProblem(error)
          : { kind: 'invalid-response' },
      );
    }
    try {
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
    } catch {
      throw new CommunityError({ kind: 'invalid-response' });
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
      source: CharacterMarketSource = 'github',
    ): Promise<number | null> {
      loaded ??= load();
      await loaded;
      const key = selectionKey(input, source);
      const previous = selections.get(key);
      const age = previous ? now() - previous.fetchedAt : Infinity;
      if (previous && age >= 0 && age < 60_000) return previous.issueNumber;
      try {
        const selected = await selections.fetch(key, {
          forceRefresh: true,
          context: { input, resolve, source },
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
