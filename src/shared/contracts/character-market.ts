import { z } from 'zod';

const CHARACTER_MARKET_SLUG = 'Playa-LimeA/LimeA-Characters';
export const CHARACTER_MARKET_REPOSITORY = `https://github.com/${CHARACTER_MARKET_SLUG}`;
export const CHARACTER_MARKET_ROOT = `https://raw.githubusercontent.com/${CHARACTER_MARKET_SLUG}/main/`;
// raw.gitcode.com 对二进制文件返回“暂不支持预览”，下载统一走 GitCode API 的 raw 接口。
export const CHARACTER_MARKET_GITCODE_ROOT = `https://api.gitcode.com/api/v5/repos/${CHARACTER_MARKET_SLUG}/raw/`;
export const CHARACTER_MARKET_API = `https://api.github.com/repos/${CHARACTER_MARKET_SLUG}`;
export const characterMarketSourceSchema = z.enum(['github', 'gitcode']);
export type CharacterMarketSource = z.infer<typeof characterMarketSourceSchema>;
export const characterMarketPreferencesSchema = z
  .object({ source: characterMarketSourceSchema })
  .strict();
export type CharacterMarketPreferences = z.infer<typeof characterMarketPreferencesSchema>;
export const DEFAULT_CHARACTER_MARKET_PREFERENCES: CharacterMarketPreferences = {
  source: 'github',
};
/** 只影响角色商店的静态资源下载；点赞和评论仍走 GitHub 议题。 */
export const CHARACTER_MARKET_ROOTS: Record<CharacterMarketSource, string> = {
  github: CHARACTER_MARKET_ROOT,
  gitcode: CHARACTER_MARKET_GITCODE_ROOT,
};

const marketId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/);
const archivePath = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[a-zA-Z0-9._/-]+\.limea$/)
  .refine((path) => path.split('/').every((part) => part && part !== '.' && part !== '..'));
const marketCharacter = z
  .object({
    id: marketId,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500),
    archive: archivePath,
    cover: z
      .object({
        path: z
          .string()
          .min(1)
          .max(240)
          .regex(/^[a-zA-Z0-9._/-]+\.webp$/)
          .refine((path) => path.split('/').every((part) => part && part !== '.' && part !== '..')),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export const characterMarketCatalogSchema = z
  .object({
    version: z.literal(1),
    works: z
      .array(
        z
          .object({
            id: marketId,
            name: z.string().trim().min(1).max(80),
            characters: z.array(marketCharacter).max(500),
          })
          .strict(),
      )
      .max(100),
  })
  .strict()
  .superRefine((catalog, context) => {
    const works = new Set<string>();
    const characters = new Set<string>();
    for (const work of catalog.works) {
      if (works.has(work.id)) context.addIssue({ code: 'custom', message: '作品标识重复' });
      works.add(work.id);
      for (const character of work.characters) {
        if (characters.has(character.id))
          context.addIssue({ code: 'custom', message: '角色标识重复' });
        if (character.cover && !character.cover.path.startsWith(`${work.id}/`))
          context.addIssue({ code: 'custom', message: '角色预览图不在作品目录中' });
        if (!character.archive.startsWith(`${work.id}/`))
          context.addIssue({ code: 'custom', message: '角色文件不在作品目录中' });
        characters.add(character.id);
      }
    }
  });
export const characterMarketCommunitySchema = z
  .object({
    version: z.literal(1),
    issues: z.record(marketId, z.number().int().positive().max(2147483647)),
  })
  .strict()
  .refine((value) => Object.keys(value.issues).length <= 5000);
export const characterMarketInstallSchema = z
  .object({
    workId: marketId,
    characterId: marketId,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type CharacterMarketInstall = z.infer<typeof characterMarketInstallSchema>;
export const characterMarketLikesSchema = characterMarketInstallSchema
  .extend({ refresh: z.boolean().optional() })
  .strict();
export type CharacterMarketLikesInput = z.infer<typeof characterMarketLikesSchema>;
export type CharacterMarketProblem =
  | { kind: 'rate-limit'; retryAt: number }
  | { kind: 'network'; codes?: string[] }
  | { kind: 'http'; status: number }
  | { kind: 'invalid-response' };
export type CharacterMarketFeedback = {
  problem?: CharacterMarketProblem;
  /** 仅在更新失败而回退到旧缓存时提供。 */
  cachedAt?: number;
};
export type CharacterMarketLikes =
  ({ issueNumber: number; count: number | null } & CharacterMarketFeedback) | null;
export const characterMarketCommentsSchema = characterMarketInstallSchema
  .extend({ page: z.number().int().min(1).max(1000) })
  .strict();
export type CharacterMarketCommentsInput = z.infer<typeof characterMarketCommentsSchema>;
export type CharacterMarketComment = {
  id: number;
  author: string | null;
  text: string;
  createdAt: string;
};
export type CharacterMarketComments = CharacterMarketFeedback & {
  configured: boolean;
  issueNumber: number | null;
  comments: CharacterMarketComment[];
  hasNext: boolean;
};
export type CharacterMarketDetail = {
  name: string;
  description: string;
  version: string;
  author: string | null;
  authorUrl: string | null;
  tags: string[];
  worldbookEntryCount: number;
  worldbookFileCount: number;
  exampleFileCount: number;
  issueNumber: number | null;
  avatar: string | null;
  cover: string | null;
};
export type CharacterMarketWork = {
  iconSha256?: string;
  id: string;
  name: string;
  characters: Array<{
    id: string;
    name: string;
    description: string;
    sha256: string;
    installed: boolean;
    coverSha256?: string;
  }>;
};
