import { z } from 'zod';
import { callbackUrl, type Settings } from './configuration.ts';
import { boundedText } from './http.ts';
import { MAX_UPSTREAM, RelayError, type Kind, type OperationResult } from './protocol.ts';

const authorizeEndpoint = 'https://dida365.com/oauth/authorize';
const tokenEndpoint = 'https://dida365.com/oauth/token';
const requiredScopes = ['tasks:read', 'tasks:write'] as const;
const scopeValue = requiredScopes.join(' ');

const tokenResponseSchema = z.object({
  access_token: z.string().min(1).max(8192),
  token_type: z.string(),
  expires_in: z.number().int().positive().optional(),
  scope: z.string().max(1024).optional(),
});

function basicCredentials(clientId: string, clientSecret: string) {
  const bytes = new TextEncoder().encode(`${clientId}:${clientSecret}`);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

export function dida365AuthorizationUrl(config: Settings, state: string) {
  const url = new URL(authorizeEndpoint);
  url.search = new URLSearchParams({
    client_id: config.CLIENT_ID,
    response_type: 'code',
    scope: scopeValue,
    state,
    redirect_uri: callbackUrl(config),
  }).toString();
  return url.href;
}

async function boundedDida365Fetch(url: string, init: RequestInit) {
  if (url !== tokenEndpoint) throw new RelayError('unexpected_endpoint', 502);
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new RelayError('upstream_outcome_unknown', 502, 'unknown');
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new RelayError('upstream_outcome_unknown', 502, 'unknown');
  }
  const body = await boundedText(response.body, MAX_UPSTREAM);
  if (!response.ok)
    throw new RelayError(
      response.status >= 400 && response.status < 500
        ? 'upstream_rejected'
        : 'upstream_outcome_unknown',
      502,
      response.status >= 400 && response.status < 500 ? 'rejected' : 'unknown',
    );
  return new Response(response.status === 204 ? null : body, {
    status: response.status,
    headers: response.headers,
  });
}

export async function performDida365(
  config: Settings,
  kind: Kind,
  credential: string,
): Promise<OperationResult> {
  if (kind !== 'authorization') throw new RelayError('invalid_operation', 400, 'not_sent');
  const response = await boundedDida365Fetch(tokenEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: basicCredentials(config.CLIENT_ID, config.CLIENT_SECRET),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: credential,
      redirect_uri: callbackUrl(config),
      scope: scopeValue,
    }),
  });
  let rawToken: unknown;
  try {
    rawToken = await response.json();
  } catch {
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  }
  const parsed = tokenResponseSchema.safeParse(rawToken);
  if (!parsed.success || parsed.data.token_type.toLowerCase() !== 'bearer')
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  const token = parsed.data;
  if (token.scope !== undefined) {
    const granted = new Set(token.scope.split(/[\s,]+/).filter(Boolean));
    if (!requiredScopes.every((item) => granted.has(item)))
      throw new RelayError('insufficient_scope', 403, 'rejected');
  }
  return {
    accessToken: token.access_token,
    expiresAt: null,
    expiryKnowledge: 'unknown',
    tokenType: 'bearer',
    identity: { workspaceName: '滴答清单' },
    requestedPermissionSet: 'dida365-read-write',
    capabilitiesVerified: false,
  };
}
