import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  ConnectionError,
  NOTION_GATEWAY,
  type Registration,
} from '../../shared/contracts/connections.ts';

export const gatewayReplySchema = z.object({
  protocolVersion: z.literal(1),
  id: z.string(),
  kind: z.enum(['authorization', 'refresh', 'revoke']),
  registrationId: z.enum(['notion', 'google', 'github', 'todoist', 'dida365', 'baidu-netdisk']),
  gatewayId: z.literal('limea-oauth-relay'),
  registrationVersion: z.literal('1'),
  status: z.enum([
    'pending',
    'exchanging',
    'ready',
    'acked',
    'cancelled',
    'expired',
    'failed',
    'unknown',
  ]),
  certainty: z.enum(['not_sent', 'rejected', 'unknown', 'confirmed']),
  expiresAt: z.number(),
  resultVersion: z.uuid().optional(),
  result: z.unknown().optional(),
  authorizationUrl: z.string().max(4096).optional(),
  error: z.string().max(128).optional(),
  cleanup: z.string().optional(),
});
export type GatewayReply = z.infer<typeof gatewayReplySchema>;
export type GatewayClient = ReturnType<typeof createGatewayClient>;
export function createGatewayClient(
  fetcher: typeof fetch = fetch,
  registration: Registration = 'notion',
) {
  let retryAt = 0;
  return {
    async post(path: string, body: unknown, signal?: AbortSignal): Promise<GatewayReply> {
      // Paths are generated exclusively by this host, never by plugins or the renderer.
      const scopedRegistration =
        registration === 'google' ||
        registration === 'todoist' ||
        registration === 'dida365' ||
        registration === 'baidu-netdisk';
      if (
        registration === 'github' ||
        !/^\/v1\/(registrations\/(?:notion|google|todoist|dida365|baidu-netdisk)\/(authorizations|token-operations)|(?:registrations\/(?:google|todoist|dida365|baidu-netdisk)\/)?(?:authorizations|token-operations)\/[at]\.[0-9a-f-]+\/(?:result|ack|cancel))$/.test(
          path,
        ) ||
        (scopedRegistration
          ? !path.startsWith(`/v1/registrations/${registration}/`)
          : path.startsWith('/v1/registrations/') && !path.startsWith('/v1/registrations/notion/'))
      )
        throw new ConnectionError('connection-gateway-path');
      if (Date.now() < retryAt) throw new ConnectionError('connection-rate-limited');
      try {
        const response = await fetcher(`${NOTION_GATEWAY}${path}`, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
        });
        if (!response.ok) {
          if (response.status === 429)
            retryAt =
              Date.now() +
              Math.min(300, Math.max(60, Number(response.headers.get('retry-after')) || 60)) * 1000;
          await response.body?.cancel();
          throw new ConnectionError(
            response.status === 429
              ? 'connection-rate-limited'
              : response.status === 403
                ? 'connection-record-unavailable'
                : 'connection-gateway-unavailable',
          );
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        try {
          for (;;) {
            const item = await reader.read();
            if (item.done) break;
            bytes += item.value.byteLength;
            if (bytes > 65536) throw new Error();
            chunks.push(item.value);
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        const reply = gatewayReplySchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        if (reply.registrationId !== registration)
          throw new ConnectionError('connection-gateway-invalid');
        return reply;
      } catch (error) {
        if (error instanceof ConnectionError) throw error;
        throw new ConnectionError('connection-gateway-unavailable');
      }
    },
  };
}

export function createGatewayTransactions(client: GatewayClient, registration: Registration) {
  const creationPath = '/v1/registrations/' + registration;
  return {
    creationPath,
    resultPath: registration === 'notion' ? '/v1' : creationPath,
    async post(path: string, body: unknown, id: string, kind: GatewayReply['kind']) {
      const reply = await client.post(path, body);
      if (reply.id !== id || reply.kind !== kind || reply.registrationId !== registration)
        throw new ConnectionError('connection-gateway-invalid');
      return reply;
    },
  };
}

export type GatewayTransactions = ReturnType<typeof createGatewayTransactions>;

export function createDeliveryProof() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}
