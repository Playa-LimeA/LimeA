import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ConnectionError } from '../../../shared/contracts/connections.ts';

// Approval and dispatch use this exact canonical request; no plugin-supplied headers or origin.
const schema = z
  .object({
    method: z.enum(['POST', 'PATCH', 'DELETE']),
    path: z.string().max(512),
    body: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
const uuid = '(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})';
const routes = [
  ['POST', /^\/v1\/(?:pages|comments|databases|data_sources|views)$/i],
  ['POST', new RegExp(`^/v1/pages/${uuid}/move$`, 'i')],
  [
    'PATCH',
    new RegExp(`^/v1/(?:pages|blocks|databases|data_sources|views|comments)/${uuid}$`, 'i'),
  ],
  ['PATCH', new RegExp(`^/v1/blocks/${uuid}/children$`, 'i')],
  ['PATCH', new RegExp(`^/v1/pages/${uuid}/markdown$`, 'i')],
  ['DELETE', new RegExp(`^/v1/(?:blocks|views|comments)/${uuid}$`, 'i')],
] as const;
function sortedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]) => [key, sortedJson(child)]),
    );
  return value;
}

export function canonicalNotionWrite(raw: unknown) {
  try {
    const value = schema.parse(raw);
    if (!routes.some(([method, pattern]) => method === value.method && pattern.test(value.path)))
      throw new Error();
    if (value.method === 'DELETE' ? value.body !== undefined : value.body === undefined)
      throw new Error();
    // Async mutations need a durable task lifecycle that this gateway does not yet provide.
    if (value.body && 'allow_async' in value.body && value.body['allow_async'] !== false)
      throw new Error();
    const body = value.body === undefined ? undefined : JSON.stringify(value.body);
    if (body && Buffer.byteLength(body) > 24000) throw new Error();
    const canonical = JSON.stringify({
      method: value.method,
      path: value.path.toLowerCase(),
      ...(body === undefined ? {} : { body: sortedJson(JSON.parse(body)) }),
    });
    return { ...value, bodyText: body, hash: createHash('sha256').update(canonical).digest('hex') };
  } catch {
    throw new ConnectionError('connection-invalid-write');
  }
}
