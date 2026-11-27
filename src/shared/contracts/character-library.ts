import { z } from 'zod';
import { valid } from 'semver';
import type { CharacterAvatar, CharacterPromptSections } from './characters.ts';
import { characterWorkSchema, type CharacterWork } from './character-work.ts';

export const BLANK_CHARACTER_ID = 'builtin:blank';
export const CHARACTER_AVATAR_BATCH_SIZE = 16;
export const CHARACTER_IMAGE_REFERENCE_LIMIT = 4;
export const CHARACTER_IMAGE_REFERENCE_EXTENSION = 'limea.imageReferences';
export const characterReferenceSchema = z
  .object({
    characterId: z.string().min(1).max(128),
    revision: z.number().int().positive(),
  })
  .strict();
export type CharacterReference = z.infer<typeof characterReferenceSchema>;
export const characterAvatarReferencesSchema = z
  .array(characterReferenceSchema)
  .min(1)
  .max(CHARACTER_AVATAR_BATCH_SIZE);
export interface CharacterAvatarRecord extends CharacterReference {
  avatar: CharacterAvatar | null;
}
export function characterAvatarKey(reference: CharacterReference): string {
  return JSON.stringify([reference.characterId, reference.revision]);
}
export const characterFileRoleSchema = z.enum([
  'system',
  'soul',
  'voiceExamples',
  'worldbook',
  'avatar',
  'cover',
  'gallery',
  'readme',
  'license',
  'fixed',
]);
const characterFilePathSchema = z.string().min(1).max(240);
const characterImageReferencePathsSchema = z
  .array(characterFilePathSchema)
  .max(CHARACTER_IMAGE_REFERENCE_LIMIT);
export const characterManifestSchema = z
  .object({
    format: z.literal('limea-character'),
    formatVersion: z.literal(1),
    id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
    version: z
      .string()
      .min(1)
      .max(64)
      .refine((value) => valid(value) !== null, '角色版本必须为有效的语义化版本号'),
    name: z.string().trim().min(1).max(80),
    nickname: z.string().trim().min(1).max(80).optional(),
    author: z
      .object({
        name: z.string().trim().min(1).max(120),
        url: z.string().url().max(2048).optional(),
      })
      .strict()
      .optional(),
    description: z.string().max(2000).default(''),
    tags: z.array(z.string().max(40)).max(32).default([]),
    files: z
      .array(
        z
          .object({
            path: characterFilePathSchema,
            role: characterFileRoleSchema,
            description: z.string().max(500).optional(),
          })
          .strict(),
      )
      .max(256)
      .default([]),
    prompts: z
      .object({
        fixed: z.array(characterFilePathSchema).max(256),
        worldbooks: z.array(characterFilePathSchema).max(256),
      })
      .strict()
      .optional(),
    extensions: z.record(z.string(), z.unknown()).default({}),
  })
  .strict()
  .superRefine((manifest, context) => {
    const references = manifest.extensions[CHARACTER_IMAGE_REFERENCE_EXTENSION];
    if (references !== undefined) {
      const parsed = characterImageReferencePathsSchema.safeParse(references);
      if (
        !parsed.success ||
        new Set(parsed.data).size !== parsed.data.length ||
        !parsed.data.every((path) =>
          manifest.files.some((file) => file.path === path && file.role === 'gallery'),
        )
      )
        context.addIssue({
          code: 'custom',
          message: '生图参考图必须指向角色卡中已声明且不重复的展示图片',
          path: ['extensions', CHARACTER_IMAGE_REFERENCE_EXTENSION],
        });
    }
    const work = manifest.extensions['limea.work'];
    if (work !== undefined && !characterWorkSchema.safeParse(work).success)
      context.addIssue({
        code: 'custom',
        message: '作品声明无效',
        path: ['extensions', 'limea.work'],
      });
    if (
      manifest.prompts &&
      manifest.files.some((file) =>
        ['system', 'soul', 'voiceExamples', 'worldbook', 'fixed'].includes(file.role),
      )
    ) {
      context.addIssue({ code: 'custom', message: '不能同时使用新旧提示词声明', path: ['files'] });
    }
    const count =
      manifest.files.length +
      (manifest.prompts?.fixed.length ?? 0) +
      (manifest.prompts?.worldbooks.length ?? 0);
    if (count > 256)
      context.addIssue({
        code: 'custom',
        message: '角色卡文件数量不能超过 256',
        path: ['prompts'],
      });
  });
export type CharacterManifest = z.infer<typeof characterManifestSchema>;
export function characterWork(manifest: CharacterManifest): CharacterWork | undefined {
  const result = characterWorkSchema.safeParse(manifest.extensions['limea.work']);
  return result.success ? result.data : undefined;
}
export function characterExampleFiles(manifest: CharacterManifest): string[] {
  const value = manifest.extensions['limea.dialogueExamples'];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
export function characterImageReferencePaths(manifest: CharacterManifest): string[] {
  return characterImageReferencePathsSchema.parse(
    manifest.extensions[CHARACTER_IMAGE_REFERENCE_EXTENSION] ?? [],
  );
}
/** 展开新旧声明，供导入校验和编辑界面使用；固定提示词顺序由清单决定。 */
export function characterDeclaredFiles(manifest: CharacterManifest): Array<{
  path: string;
  role: z.infer<typeof characterFileRoleSchema> | 'fixed';
  description?: string | undefined;
}> {
  return [
    ...(manifest.prompts?.fixed.map((path) => ({ path, role: 'fixed' as const })) ?? []),
    ...(manifest.prompts?.worldbooks.map((path) => ({ path, role: 'worldbook' as const })) ?? []),
    ...manifest.files,
  ];
}
export interface WorldbookEntry {
  id: string;
  name: string;
  triggers: string[];
  permanent: boolean;
  linkedTriggers: string[];
  content: string;
}
export interface CharacterRuntime extends CharacterPromptSections {
  system?: string;
  fixedPrompts?: string[];
  worldbook: WorldbookEntry[];
  imageReferencePaths?: string[];
}
export interface CharacterSummary {
  work?: CharacterWork;
  characterId: string;
  revision: number;
  name: string;
  description: string;
  version: string;
  avatar: CharacterAvatar | null;
  cover: string | null;
  builtin: boolean;
}
export interface CharacterDocument extends CharacterSummary {
  manifest: CharacterManifest;
  texts: Record<string, string>;
  entryCount: number;
  referenceImages: { path: string; name: string; preview: string }[];
}
export interface ConversationCharacter {
  character: CharacterSummary;
  latestRevision: number;
  activatedEntryIds: string[];
}
export interface CharacterSnapshot extends CharacterRuntime {
  name?: string;
  characterId: string;
  revision: number;
}
export const characterLibraryRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('avatars'), references: characterAvatarReferencesSchema }).strict(),
  z.object({ type: z.literal('duplicate'), characterId: z.string().min(1).max(128) }).strict(),
  z.object({ type: z.literal('create'), name: z.string().trim().min(1).max(80) }).strict(),
  z.object({ type: z.literal('list') }).strict(),
  z.object({ type: z.literal('get'), characterId: z.string().max(128) }).strict(),
  z.object({ type: z.literal('delete'), characterId: z.string().max(128) }).strict(),
  z
    .object({
      type: z.literal('remove-reference-image'),
      characterId: z.string().max(128),
      expectedRevision: z.number().int().positive(),
      path: characterFilePathSchema,
    })
    .strict(),
  z.object({ type: z.literal('binding'), sessionId: z.string().max(128) }).strict(),
  z
    .object({
      type: z.literal('upgrade'),
      sessionId: z.string().max(128),
      expectedRevision: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      type: z.literal('save'),
      characterId: z.string().max(128),
      expectedRevision: z.number().int().positive(),
      name: z.string().trim().min(1).max(80),
      description: z.string().max(2000),
      texts: z.record(z.string(), z.string().max(1024 * 1024)),
      newFiles: z
        .array(
          z
            .object({
              path: characterFilePathSchema,
              kind: z.enum(['fixed', 'worldbook', 'examples']),
            })
            .strict(),
        )
        .max(256)
        .optional(),
    })
    .strict(),
]);
export type CharacterLibraryRequest = z.infer<typeof characterLibraryRequestSchema>;
export const characterImageInputSchema = z
  .object({
    characterId: z.string().min(1).max(128),
    expectedRevision: z.number().int().positive(),
    role: z.enum(['avatar', 'cover', 'reference']),
  })
  .strict();
export type CharacterImageInput = z.infer<typeof characterImageInputSchema>;
export interface CharacterLibraryResults {
  avatars: CharacterAvatarRecord[];
  duplicate: CharacterDocument;
  create: CharacterDocument;
  list: CharacterSummary[];
  get: CharacterDocument;
  delete: null;
  'remove-reference-image': CharacterDocument;
  binding: ConversationCharacter;
  upgrade: ConversationCharacter;
  save: CharacterDocument;
}
export interface CharacterLibraryApi {
  getCharacterWorkIcon(
    input: import('./character-work').CharacterWorkIconInput,
  ): Promise<string | null>;
  characterLibrary<T extends CharacterLibraryRequest>(
    input: T,
  ): Promise<CharacterLibraryResults[T['type']]>;
  listPositionTemplates(): Promise<
    import('./position-template-market').PositionTemplateListing | null
  >;
  readPositionTemplate(
    input: import('./position-template-market').PositionTemplateSelection,
  ): Promise<import('./position-template-market').PositionTemplate>;
  listCharacterMarket(): Promise<import('./character-market').CharacterMarketWork[]>;
  getCharacterMarketPreferences(): Promise<import('./character-market').CharacterMarketPreferences>;
  saveCharacterMarketPreferences(
    input: import('./character-market').CharacterMarketPreferences,
  ): Promise<import('./character-market').CharacterMarketPreferences>;
  getCharacterMarketLikes(
    input: import('./character-market').CharacterMarketLikesInput,
  ): Promise<import('./character-market').CharacterMarketLikes>;
  getCharacterMarketComments(
    input: import('./character-market').CharacterMarketCommentsInput,
  ): Promise<import('./character-market').CharacterMarketComments>;
  getCharacterMarketDetail(
    input: import('./character-market').CharacterMarketInstall,
  ): Promise<import('./character-market').CharacterMarketDetail>;
  getCharacterMarketCover(
    input: import('./character-market').CharacterMarketInstall,
  ): Promise<string | null>;
  installMarketCharacter(
    input: import('./character-market').CharacterMarketInstall,
  ): Promise<CharacterDocument>;
  importCharacterCard(): Promise<CharacterDocument | null>;
  exportCharacterCard(characterId: string): Promise<boolean>;
  chooseCharacterImage(input: CharacterImageInput): Promise<CharacterDocument | null>;
}
