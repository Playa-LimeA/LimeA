import { z } from 'zod';
import { jsonValue } from './json.ts';

export const MCP_LIMITS = Object.freeze({
  tools: 256,
  enabledTools: 64,
  definitionBytes: 65536,
  inputBytes: 30000,
  resultBytes: 262144,
  messageBytes: 1048576,
  connectMs: 15000,
  callMs: 60000,
  maxCallMs: 300000,
});
const id = z.string().min(1).max(128);
const revision = z.number().int().nonnegative().safe();
export const mcpUrlSchema = z
  .string()
  .max(2048)
  .transform((value, context) => {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search)
        throw new Error();
      return url.href;
    } catch {
      context.addIssue({ code: 'custom', message: 'mcp-invalid-url' });
      return z.NEVER;
    }
  });
export const mcpHeadersSchema = z
  .record(z.string(), z.string().max(8192))
  .superRefine((headers, ctx) => {
    for (const [name, value] of Object.entries(headers)) {
      if (
        !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
        [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
        /^(host|connection|content-length|content-type|accept|transfer-encoding|cookie|origin|mcp-.*|last-event-id)$/i.test(
          name,
        )
      )
        ctx.addIssue({ code: 'custom', message: 'mcp-invalid-header', path: [name] });
    }
    if (new TextEncoder().encode(JSON.stringify(headers)).length > 16384)
      ctx.addIssue({ code: 'custom', message: 'mcp-headers-too-large' });
  });
export const mcpToolNameSchema = z.custom<`mcp_${string}`>(
  (value) => typeof value === 'string' && /^mcp_[a-f0-9]{48}$/.test(value),
);
export const isMcpToolName = (value: string): value is `mcp_${string}` =>
  mcpToolNameSchema.safeParse(value).success;
export const mcpInputSchema = z
  .record(z.string(), jsonValue)
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= MCP_LIMITS.inputBytes,
  );
export const mcpDefinitionSchema = z
  .object({
    name: z.string().min(1).max(128),
    modelName: mcpToolNameSchema,
    description: z.string().max(16384),
    inputSchema: z.record(z.string(), jsonValue),
    outputSchema: z.record(z.string(), jsonValue).optional(),
    annotations: z.record(z.string(), jsonValue).optional(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type McpDefinition = z.infer<typeof mcpDefinitionSchema>;
export const mcpServerSchema = z
  .object({
    serverId: z.uuid(),
    name: z.string().trim().min(1).max(128),
    url: mcpUrlSchema,
    revision,
    credentialVersion: revision,
    catalogRevision: revision,
    generation: z.string().nullable(),
    encryptedHeaders: z.string().max(65536).nullable(),
    removed: z.boolean(),
    timeoutMs: z.number().int().min(1000).max(MCP_LIMITS.maxCallMs),
    tools: z.array(mcpDefinitionSchema).max(MCP_LIMITS.tools),
  })
  .strict();
export type McpServer = z.infer<typeof mcpServerSchema>;
export const mcpBindingSchema = z
  .object({
    serverId: z.uuid(),
    workspaceId: id,
    revision,
    enabled: z.boolean(),
    tools: z
      .array(
        z
          .object({ name: z.string().min(1).max(128), hash: z.string(), readOnly: z.boolean() })
          .strict(),
      )
      .max(MCP_LIMITS.enabledTools),
  })
  .strict();
export const mcpBindingWriteSchema = mcpBindingSchema.extend({ serverRevision: revision });
export type McpBindingWrite = z.infer<typeof mcpBindingWriteSchema>;
export type McpBinding = z.infer<typeof mcpBindingSchema>;
export const mcpSnapshotSchema = z
  .object({
    serverId: z.uuid(),
    serverName: z.string().max(128),
    url: mcpUrlSchema,
    configRevision: revision,
    catalogRevision: revision,
    credentialVersion: revision,
    generation: id,
    workspaceId: id,
    bindingRevision: revision,
    toolName: z.string().min(1).max(128),
    modelName: mcpToolNameSchema,
    definitionHash: z.string(),
    readOnly: z.boolean(),
  })
  .strict();
export type McpSnapshot = z.infer<typeof mcpSnapshotSchema>;
export const mcpResultSchema = z
  .object({
    type: z.literal('mcp'),
    version: z.literal(1),
    serverId: z.uuid(),
    serverName: z.string().max(128),
    toolName: z.string().max(128),
    definitionHash: z.string(),
    text: z.array(z.string()),
    structuredContent: jsonValue.optional(),
    omitted: z.array(z.string()),
    truncated: z.boolean(),
  })
  .strict()
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= MCP_LIMITS.resultBytes,
  );
export type McpResult = z.infer<typeof mcpResultSchema>;
export type McpCallState =
  'pending' | 'responded' | 'completed' | 'not-sent' | 'failed' | 'unknown' | 'resolved';
export interface McpCall {
  executionId: string;
  runId: string;
  snapshot: McpSnapshot;
  input: Record<string, import('./json.ts').JsonValue>;
  status: McpCallState;
  createdAt: number;
  error: string | null;
  resolution: string | null;
  revision: number;
}
export interface McpView {
  servers: (Omit<McpServer, 'encryptedHeaders'> & {
    hasCredentials: boolean;
    state: string;
    error?: string;
  })[];
  bindings: McpBinding[];
  calls: McpCall[];
}
export const mcpRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), workspaceId: id.optional() }).strict(),
  z
    .object({
      action: z.literal('save'),
      serverId: z.uuid(),
      expectedRevision: revision,
      name: z.string().trim().min(1).max(128),
      url: mcpUrlSchema,
      timeoutMs: z.number().int().min(1000).max(MCP_LIMITS.maxCallMs).default(MCP_LIMITS.callMs),
      credentials: z.enum(['keep', 'replace', 'clear']),
      headers: mcpHeadersSchema.optional(),
    })
    .strict(),
  z.object({ action: z.literal('test'), serverId: z.uuid() }).strict(),
  z
    .object({ action: z.literal('remove'), serverId: z.uuid(), expectedRevision: revision })
    .strict(),
  z.object({ action: z.literal('bind'), input: mcpBindingWriteSchema }).strict(),
  z
    .object({
      action: z.literal('resolve'),
      executionId: id,
      expectedRevision: revision,
      conclusion: z.enum(['applied', 'not-applied']),
      note: z.string().trim().min(1).max(2000),
    })
    .strict(),
]);
export type McpRequest = z.infer<typeof mcpRequestSchema>;
export interface McpApi {
  request(input: McpRequest): Promise<McpView>;
}
export const mcpSecretBindingSchema = z
  .object({
    serverId: z.uuid(),
    endpoint: mcpUrlSchema,
    credentialVersion: revision,
    purpose: z.literal('mcp-headers'),
  })
  .strict();
export type McpSecretBinding = z.infer<typeof mcpSecretBindingSchema>;
export const mcpHostRequestSchema = z.discriminatedUnion('action', [
  z
    .object({ action: z.literal('seal'), binding: mcpSecretBindingSchema, value: mcpHeadersSchema })
    .strict(),
  z
    .object({
      action: z.literal('open'),
      binding: mcpSecretBindingSchema,
      ciphertext: z.string().max(65536),
    })
    .strict(),
]);
export type McpHostRequest = z.infer<typeof mcpHostRequestSchema>;
export type McpHostReply = { ok: true; value: string } | { ok: false; code: string };
export class McpError extends Error {
  readonly code: string;
  constructor(code: string, options?: ErrorOptions) {
    super(code, options);
    this.code = code;
    this.name = 'McpError';
  }
}
export const mcpApprovalTarget = (snapshot: McpSnapshot) =>
  JSON.stringify(mcpSnapshotSchema.parse(snapshot));
