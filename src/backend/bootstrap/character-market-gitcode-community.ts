import { z } from 'zod';
import {
  CHARACTER_MARKET_GITCODE_API,
  type CharacterMarketComments,
  type CharacterMarketProblem,
} from '../../shared/contracts/character-market.ts';
import { readMarketBody } from './character-market-http.ts';

const TIMEOUT = 20_000;
const MAX_BYTES = 4 * 1024 * 1024;
const PAGE_SIZE = 20;
const commentSchema = z
  .array(
    z.object({
      id: z.number().int().positive(),
      body: z.string().max(65536),
      user: z.object({ login: z.string().max(100) }).nullable(),
      created_at: z
        .string()
        .max(64)
        .refine((value) => !Number.isNaN(Date.parse(value))),
    }),
  )
  .max(PAGE_SIZE + 1);
class GitCodeCommunityError extends Error {
  readonly problem: CharacterMarketProblem;
  constructor(problem: CharacterMarketProblem) {
    super(problem.kind);
    this.problem = problem;
  }
}

/** GitCode 议题评论只读适配；多取一条判断是否还有下一页，避免依赖分页响应头。 */
export function createGitCodeMarketCommunity(
  options: {
    fetch?: typeof fetch;
    now?: () => number;
  } = {},
) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  return {
    async comments(issueNumber: number, page: number): Promise<CharacterMarketComments> {
      try {
        const url = new URL(`${CHARACTER_MARKET_GITCODE_API}/issues/${issueNumber}/comments`);
        url.searchParams.set('per_page', String(PAGE_SIZE + 1));
        url.searchParams.set('page', String(page));
        const response = await fetcher(url, {
          signal: AbortSignal.timeout(TIMEOUT),
          redirect: 'error',
        });
        if (!response.ok) {
          if (response.status === 429) {
            const retryAfter = Number(response.headers.get('retry-after'));
            throw new GitCodeCommunityError({
              kind: 'rate-limit',
              retryAt: now() + (retryAfter > 0 ? retryAfter * 1000 : 60_000),
            });
          }
          throw new GitCodeCommunityError({ kind: 'http', status: response.status });
        }
        const bytes = await readMarketBody(response, MAX_BYTES);
        const rows = commentSchema.parse(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
        );
        return {
          configured: true,
          issueNumber,
          comments: rows.slice(0, PAGE_SIZE).map((row) => ({
            id: row.id,
            author: row.user?.login ?? null,
            text: row.body,
            createdAt: row.created_at,
          })),
          hasNext: rows.length > PAGE_SIZE,
        };
      } catch (error) {
        const problem: CharacterMarketProblem =
          error instanceof GitCodeCommunityError
            ? error.problem
            : error instanceof Error &&
                ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)
              ? { kind: 'network' }
              : { kind: 'invalid-response' };
        return { configured: true, issueNumber, comments: [], hasNext: false, problem };
      }
    },
  };
}
