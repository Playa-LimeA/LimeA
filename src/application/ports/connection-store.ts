import { z } from 'zod';
import type { Registration } from '../../shared/contracts/connections.ts';
import type { GroupReadRequest } from '../connections/providers/group-connector-tools.ts';
const ciphertext = z.string().min(1).max(262144);
const identity = z
  .object({
    emailAddress: z.string().max(320).optional(),
    botId: z.string().max(256).optional(),
    workspaceId: z.string().max(256).optional(),
    workspaceName: z.string().max(1024).optional(),
    userId: z.string().max(256).optional(),
  })
  .strict();
export const connectionTokenSchema = z
  .object({
    accessToken: z.string().min(1).max(8192),
    refreshToken: z.string().min(1).max(8192).optional(),
    tokenType: z.literal('bearer'),
    expiresAt: z.number().nullable(),
    expiryKnowledge: z.enum(['known', 'unknown']),
    identity,
    requestedPermissionSet: z.enum([
      'notion-read',
      'gmail-modify',
      'github-repository',
      'todoist-read-write',
      'dida365-read-write',
      'baidu-netdisk-read-write',
    ]),
    capabilitiesVerified: z.literal(false),
  })
  .strict();
export type ConnectionToken = z.infer<typeof connectionTokenSchema>;
const record = z
  .object({
    id: z.uuid(),
    generation: z.number().int().nonnegative(),
    credentialVersion: z.number().int().nonnegative(),
    status: z.enum(['connected', 'reauthorization_required', 'disconnected']),
    identity,
    credentials: ciphertext.nullable(),
    expiresAt: z.number().nullable(),
    expiryKnowledge: z.enum(['known', 'unknown']),
    remoteRevocation: z.enum(['not_requested', 'pending', 'confirmed', 'unknown', 'failed']),
    error: z.string().nullable(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
const flow = z
  .object({
    id: z.uuid(),
    createdAt: z.number(),
    expiresAt: z.number(),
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
    secret: ciphertext.nullable(),
    remoteId: z.string().nullable(),
    resultVersion: z.string().nullable(),
    connectionId: z.uuid(),
    error: z.string().nullable(),
    cancelConfirmed: z.boolean(),
    userCode: z.string().max(32).optional(),
  })
  .strict();
const operation = z
  .object({
    id: z.uuid(),
    connectionId: z.uuid(),
    generation: z.number().int(),
    credentialVersion: z.number().int(),
    kind: z.enum(['refresh', 'revoke']),
    status: z.enum(['planned', 'in_flight', 'committed', 'completed', 'failed', 'unknown']),
    createdAt: z.number(),
    secret: ciphertext.nullable(),
    source: ciphertext.nullable(),
    remoteId: z.string(),
    resultVersion: z.string().nullable(),
    error: z.string().nullable(),
  })
  .strict();
const grant = z
  .object({
    installationId: z.uuid(),
    digest: z.string().length(64),
    connectionId: z.uuid(),
    generation: z.number().int(),
    version: z.number().int(),
    allowed: z.boolean(),
    permissionSet: z
      .enum([
        'notion-read',
        'notion-read-write',
        'gmail-modify',
        'github-repository',
        'todoist-read-write',
        'dida365-read-write',
        'baidu-netdisk-read-write',
      ])
      .optional(),
  })
  .strict();
export const connectionRunBindingSchema = z
  .object({
    runId: z.string(),
    sessionId: z.string(),
    connectionId: z.uuid(),
    generation: z.number().int(),
    grantVersion: z.number().int(),
    installationId: z.uuid(),
    digest: z.string().length(64),
    permissionSet: z
      .enum([
        'notion-read',
        'notion-read-write',
        'gmail-modify',
        'github-repository',
        'todoist-read-write',
        'dida365-read-write',
        'baidu-netdisk-read-write',
      ])
      .optional(),
  })
  .strict();
export type ConnectionRunBinding = z.infer<typeof connectionRunBindingSchema>;
export const connectionStateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    current: record.nullable(),
    authorization: flow.nullable(),
    operations: z.array(operation).max(32),
    grants: z.array(grant).max(64),
  })
  .strict();
export type ConnectionState = z.infer<typeof connectionStateSchema>;
export type ConnectionRecord = NonNullable<ConnectionState['current']>;
export type CredentialOperation = ConnectionState['operations'][number];
export const DEFAULT_CONNECTION_STATE: ConnectionState = {
  revision: 0,
  current: null,
  authorization: null,
  operations: [],
  grants: [],
};
export interface ConnectionStore {
  beginConnectionWrite(input: {
    registration?: Registration;
    runId: string;
    sessionId: string;
    executionId: string;
    connectionId: string;
    generation: number;
    method: string;
    path: string;
    hash: string;
    createdAt: number;
    workspaceId?: string | undefined;
    workspaceName?: string | undefined;
  }): Promise<void>;
  finishConnectionWrite(input: {
    executionId: string;
    status: 'completed' | 'failed' | 'unknown';
    code: string | null;
  }): Promise<void>;
  recoverConnectionWrites(): Promise<void>;
  listUnresolvedConnectionWrites(registration?: Registration): Promise<
    Array<{
      executionId: string;
      inputJson: string;
      createdAt: number;
      workspaceId: string | null;
      workspaceName: string | null;
    }>
  >;
  resolveConnectionWrite(input: {
    registration?: Registration;
    executionId: string;
    resolvedAt: number;
  }): Promise<void>;
  getConnectionWriteStatus(
    executionId: string,
  ): Promise<'pending' | 'completed' | 'failed' | 'unknown' | 'resolved' | null>;
  beginConnectionRead(input: {
    registration?: Registration;
    id: string;
    runId: string;
    sessionId: string;
    executionId: string;
    connectionId: string;
    generation: number;
    operation: 'search' | 'page' | 'children';
    groupRead?: GroupReadRequest;
    createdAt: number;
  }): Promise<void>;
  finishConnectionRead(input: {
    id: string;
    status: 'completed' | 'failed';
    code: string | null;
    groupHits?: string[];
  }): Promise<void>;
  recoverConnectionReads(): Promise<void>;
  getConnectionState(registration?: Registration): Promise<ConnectionState>;
  saveConnectionState(input: {
    registration?: Registration;
    expectedRevision: number;
    state: ConnectionState;
  }): Promise<ConnectionState>;
  bindConnectionRun(input: ConnectionRunBinding, registration?: Registration): Promise<void>;
  getConnectionRun(
    runId: string,
    registration?: Registration,
  ): Promise<ConnectionRunBinding | null>;
  finishConnectionRun(runId: string, registration?: Registration): Promise<void>;
}
