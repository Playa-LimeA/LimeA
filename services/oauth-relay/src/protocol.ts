import { z } from 'zod';

export const PROTOCOL_VERSION = 1;
export const AUTH_TTL = 10 * 60_000;
export const RESULT_TTL = 5 * 60_000;
export const INFLIGHT_TTL = 30_000;
export const TOMBSTONE_TTL = 24 * 60 * 60_000;
export const MAX_BODY = 16 * 1024;
export const MAX_UPSTREAM = 64 * 1024;
export const hashSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const idSchema = z.string().regex(/^[at]\.[0-9a-f-]{36}$/);
const base = {
  protocolVersion: z.literal(PROTOCOL_VERSION),
  requestId: z.uuid().transform((v) => v.toLowerCase()),
  createdAt: z.number().int().positive(),
  deliveryChallenge: hashSchema,
};
export const authorizationSchema = z.strictObject({
  ...base,
  permissionSet: z.enum([
    'notion-read',
    'gmail-modify',
    'todoist-read-write',
    'dida365-read-write',
    'baidu-netdisk-read-write',
  ]),
});
export const tokenOperationSchema = z.strictObject({
  ...base,
  operation: z.enum(['refresh', 'revoke']),
  token: z.string().min(1).max(8192),
});
export const proofSchema = z.strictObject({ deliveryVerifier: hashSchema });
export const ackSchema = proofSchema.extend({ resultVersion: z.string().uuid() });
export type AuthorizationInput = z.infer<typeof authorizationSchema>;
export type TokenOperationInput = z.infer<typeof tokenOperationSchema>;
export type Certainty = 'not_sent' | 'rejected' | 'unknown' | 'confirmed';
export type Status =
  'pending' | 'exchanging' | 'ready' | 'acked' | 'cancelled' | 'expired' | 'failed' | 'unknown';
export type Kind = 'authorization' | 'refresh' | 'revoke';
export interface TokenResult {
  accessToken: string;
  refreshToken?: string;
  tokenType: 'bearer';
  expiresAt: number | null;
  expiryKnowledge: 'known' | 'unknown';
  identity: {
    botId?: string;
    workspaceId?: string;
    workspaceName?: string;
    userId?: string;
    emailAddress?: string;
  };
  requestedPermissionSet:
    | 'notion-read'
    | 'gmail-modify'
    | 'todoist-read-write'
    | 'dida365-read-write'
    | 'baidu-netdisk-read-write';
  capabilitiesVerified: false;
}
export type OperationResult = TokenResult | { revoked: true };
export interface Envelope {
  keyId: string;
  iv: string;
  ciphertext: string;
}
export interface Transaction {
  schemaVersion: 1;
  id: string;
  kind: Kind;
  registrationId: string;
  gatewayId: string;
  configStamp: string;
  registrationVersion: string;
  fingerprint: string;
  deliveryChallenge: string;
  createdAt: number;
  purgeAt: number;
  expiresAt: number;
  status: Status;
  certainty: Certainty;
  stateHash?: string;
  material?: Envelope;
  resultVersion?: string;
  dispatchedAt?: number;
  error?: string;
  cleanup?: 'unconfirmed' | 'confirmed';
}
export class RelayError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 400,
    public readonly certainty: Certainty = 'not_sent',
  ) {
    super(code);
  }
}
export function fresh(createdAt: number, now = Date.now()) {
  if (createdAt < now - AUTH_TTL || createdAt > now + 60_000) throw new RelayError('stale_request');
}
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new RelayError('invalid_request');
  return result.data;
}
export function summary(record: Transaction) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    id: record.id,
    kind: record.kind,
    registrationId: record.registrationId,
    gatewayId: record.gatewayId,
    registrationVersion: record.registrationVersion,
    status: record.status,
    certainty: record.certainty,
    expiresAt: record.expiresAt,
    resultVersion: record.resultVersion,
    error: record.error,
    cleanup: record.cleanup,
  };
}
