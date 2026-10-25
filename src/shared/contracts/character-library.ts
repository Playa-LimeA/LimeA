import { z } from 'zod';
import { valid } from 'semver';
import type { CharacterAvatar, CharacterPromptSections } from './characters.ts';

export const BLANK_CHARACTER_ID = 'builtin:blank';
export const LIMIA_CHARACTER_ID = 'builtin:limia';
export const CHARACTER_AVATAR_BATCH_SIZE = 16;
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
]);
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
            path: z.string().min(1).max(240),
            role: characterFileRoleSchema,
            description: z.string().max(500).optional(),
          })
          .strict(),
      )
      .max(256),
    extensions: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type CharacterManifest = z.infer<typeof characterManifestSchema>;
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
  worldbook: WorldbookEntry[];
}
export interface CharacterSummary {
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
}
export interface ConversationCharacter {
  character: CharacterSummary;
  latestRevision: number;
  activatedEntryIds: string[];
}
export interface CharacterSnapshot extends CharacterRuntime {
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
    })
    .strict(),
]);
export type CharacterLibraryRequest = z.infer<typeof characterLibraryRequestSchema>;
export const characterImageInputSchema = z
  .object({
    characterId: z.string().min(1).max(128),
    expectedRevision: z.number().int().positive(),
    role: z.enum(['avatar', 'cover']),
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
  binding: ConversationCharacter;
  upgrade: ConversationCharacter;
  save: CharacterDocument;
}
export interface CharacterLibraryApi {
  characterLibrary<T extends CharacterLibraryRequest>(
    input: T,
  ): Promise<CharacterLibraryResults[T['type']]>;
  importCharacterCard(): Promise<CharacterDocument | null>;
  exportCharacterCard(characterId: string): Promise<boolean>;
  chooseCharacterImage(input: CharacterImageInput): Promise<CharacterDocument | null>;
}
