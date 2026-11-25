import { z } from 'zod';
import { callbackUrl, type Settings } from './configuration.ts';
import { boundedText } from './http.ts';
import { MAX_UPSTREAM, RelayError, type Kind, type OperationResult } from './protocol.ts';

const authorizeEndpoint = 'https://todoist.com/oauth/authorize';
const tokenEndpoint = 'https://api.todoist.com/oauth/access_token';
const revokeEndpoint = 'https://api.todoist.com/api/v1/access_tokens';
const profileEndpoint = 'https://api.todoist.com/api/v1/user';
const requiredScopes = ['data:read_write', 'data:delete'] as const;
const scopeValue = requiredScopes.join(',');

const tokenResponseSchema = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192).optional(),
  token_type: z.string(),
  expires_in: z.number().int().positive().optional(),
  scope: z.string().max(1024).optional(),
});

const userProfileSchema = z.object({
  id: z.union([z.string().min(1).max(256), z.number().int().nonnegative()]),
  email: z.email().max(320),
  full_name: z.string().max(256).nullable().optional(),
});

function basicCredentials(clientId: string, clientSecret: string) {
  const bytes = new TextEncoder().encode(`${clientId}:${clientSecret}`);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

export function todoistAuthorizationUrl(config: Settings, state: string) {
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

async function boundedTodoistFetch(url: string, init: RequestInit) {
  if (![tokenEndpoint, revokeEndpoint, profileEndpoint].includes(url))
    throw new RelayError('unexpected_endpoint', 502);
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

export async function performTodoist(
  config: Settings,
  kind: Kind,
  credential: string,
): Promise<OperationResult> {
  if (kind === 'revoke') {
    await boundedTodoistFetch(revokeEndpoint, {
      method: 'DELETE',
      headers: {
        Authorization: basicCredentials(config.CLIENT_ID, config.CLIENT_SECRET),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ token: credential, token_type_hint: 'access_token' }),
    });
    return { revoked: true };
  }
  const response = await boundedTodoistFetch(tokenEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body:
      kind === 'authorization'
        ? new URLSearchParams({
            client_id: config.CLIENT_ID,
            client_secret: config.CLIENT_SECRET,
            code: credential,
            redirect_uri: callbackUrl(config),
          })
        : new URLSearchParams({
            client_id: config.CLIENT_ID,
            client_secret: config.CLIENT_SECRET,
            grant_type: 'refresh_token',
            refresh_token: credential,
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
  const hasBoundedRefresh = kind === 'refresh' || token.refresh_token !== undefined;
  if (hasBoundedRefresh && (!token.expires_in || token.expires_in > 365 * 86400))
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  let identity = {};
  if (kind === 'authorization') {
    const profileResponse = await boundedTodoistFetch(profileEndpoint, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token.access_token}` },
    });
    let rawProfile: unknown;
    try {
      rawProfile = await profileResponse.json();
    } catch {
      throw new RelayError('invalid_upstream_response', 502, 'unknown');
    }
    const account = userProfileSchema.safeParse(rawProfile);
    if (!account.success) throw new RelayError('invalid_upstream_response', 502, 'unknown');
    const fullName = account.data.full_name?.trim();
    identity = {
      userId: String(account.data.id),
      emailAddress: account.data.email,
      workspaceName: fullName || account.data.email,
    };
  }
  return {
    accessToken: token.access_token,
    ...(hasBoundedRefresh ? { refreshToken: token.refresh_token ?? credential } : {}),
    expiresAt: hasBoundedRefresh && token.expires_in ? Date.now() + token.expires_in * 1000 : null,
    expiryKnowledge: hasBoundedRefresh ? 'known' : 'unknown',
    tokenType: 'bearer',
    identity,
    requestedPermissionSet: 'todoist-read-write',
    capabilitiesVerified: false,
  };
}
