import { z } from 'zod';

export const NOTION_GATEWAY = 'https://oauth.playalimea.cn';
export const NOTION_REGISTRATION = 'notion';
export type Registration = 'notion' | 'google' | 'github' | 'todoist' | 'dida365' | 'baidu-netdisk';
export const GITHUB_CLIENT_ID = 'Iv23liVqyTYU12R0lEZo';
export const GITHUB_INSTALL_URL = 'https://github.com/apps/limea-connector/installations/new';
export const GITHUB_AUTHORIZATIONS_URL =
  'https://github.com/settings/connections/applications/' + GITHUB_CLIENT_ID;
export const GITHUB_PLUGIN_ID = 'connectors.github';
export const GMAIL_PLUGIN_ID = 'connectors.gmail';
export const NOTION_PLUGIN_ID = 'connectors.notion';
export const TODOIST_PLUGIN_ID = 'connectors.todoist';
export const DIDA365_PLUGIN_ID = 'connectors.dida365';
export const BAIDU_NETDISK_PLUGIN_ID = 'connectors.baidu-netdisk';
export const connectionActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('view') }).strict(),
  z.object({ action: z.literal('authorize') }).strict(),
  z.object({ action: z.literal('resume') }).strict(),
  z.object({ action: z.literal('cancel') }).strict(),
  z.object({ action: z.literal('disconnect') }).strict(),
  z.object({ action: z.literal('refresh') }).strict(),
  z.object({ action: z.enum(['manage', 'install']) }).strict(),
  z
    .object({
      action: z.literal('grant'),
      allowed: z.boolean(),
      expectedConnectionId: z.uuid().optional(),
      expectedGeneration: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ action: z.literal('review-unknown') }).strict(),
  z
    .object({ action: z.literal('resolve-unknown'), executionId: z.string().min(1).max(192) })
    .strict(),
]);
export type ConnectionAction = z.infer<typeof connectionActionSchema>;
export const connectionRequestSchema = z
  .object({
    pluginId: z.string().min(1).max(128),
    installationId: z.uuid(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    request: connectionActionSchema,
  })
  .strict();
export type ConnectionRequest = z.infer<typeof connectionRequestSchema>;
export const connectionViewSchema = z
  .object({
    revision: z.number().int(),
    unknownWrites: z
      .array(
        z
          .object({
            executionId: z.string().min(1).max(192),
            inputJson: z.string().max(30000),
            createdAt: z.number().int().nonnegative(),
            workspaceId: z.string().max(256).nullable().optional(),
            workspaceName: z.string().max(1024).nullable().optional(),
          })
          .strict(),
      )
      .max(100)
      .optional(),
    connection: z
      .object({
        id: z.string(),
        generation: z.number().int(),
        status: z.enum(['connected', 'reauthorization_required', 'disconnected']),
        workspaceName: z.string(),
        userKnown: z.boolean(),
        expiresAt: z.number().nullable(),
        expiryKnowledge: z.enum(['known', 'unknown']),
        remoteRevocation: z.enum(['not_requested', 'pending', 'confirmed', 'unknown', 'failed']),
        error: z.string().nullable(),
      })
      .strict()
      .nullable(),
    authorization: z
      .object({
        status: z.enum([
          'preparing',
          'authorizing',
          'persisted',
          'completed',
          'cancelled',
          'failed',
          'expired',
          'unknown',
        ]),
        pending: z.boolean(),
        userCode: z.string().max(32).optional(),
        expiresAt: z.number(),
        error: z.string().nullable(),
      })
      .strict()
      .nullable(),
    operation: z
      .object({ kind: z.enum(['refresh', 'revoke']), status: z.string() })
      .strict()
      .nullable(),
    plugin: z
      .object({
        installed: z.boolean(),
        active: z.boolean(),
        allowed: z.boolean(),
        name: z.string(),
      })
      .strict(),
  })
  .strict();
export type ConnectionView = z.infer<typeof connectionViewSchema>;
export interface ConnectionApi {
  connectionRequest(input: ConnectionRequest): Promise<ConnectionView>;
}

// This transport is only between the trusted backend and main process, never the preload API.
export const connectionSecretBindingSchema = z
  .object({
    gateway: z.enum([NOTION_GATEWAY, 'https://github.com']),
    registration: z.enum([
      NOTION_REGISTRATION,
      'google',
      'github',
      'todoist',
      'dida365',
      'baidu-netdisk',
    ]),
    id: z.uuid(),
    generation: z.number().int().nonnegative(),
    version: z.number().int().nonnegative(),
    purpose: z.enum(['authorization', 'operation', 'credentials']),
  })
  .strict()
  .refine(
    (binding) =>
      binding.gateway ===
      (binding.registration === 'github' ? 'https://github.com' : NOTION_GATEWAY),
  );
export type ConnectionSecretBinding = z.infer<typeof connectionSecretBindingSchema>;
export const connectionHostRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('check') }).strict(),
  z
    .object({
      action: z.literal('browse'),
      registration: z
        .enum(['notion', 'google', 'github', 'todoist', 'dida365', 'baidu-netdisk'])
        .default('notion'),
      url: z.string().max(4096),
    })
    .strict(),
  z
    .object({
      action: z.literal('seal'),
      binding: connectionSecretBindingSchema,
      value: z.string().max(131072),
    })
    .strict(),
  z
    .object({
      action: z.literal('open'),
      binding: connectionSecretBindingSchema,
      ciphertext: z.string().max(262144),
    })
    .strict(),
]);
export type ConnectionHostRequest = z.infer<typeof connectionHostRequestSchema>;
export type ConnectionHostReply = { ok: true; value: string } | { ok: false; code: string };
export class ConnectionError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'ConnectionError';
    this.code = code;
  }
}

export type NotionRead = 'search' | 'page' | 'children';
