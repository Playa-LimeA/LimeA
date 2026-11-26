import { z } from 'zod';
import { callbackUrl, type Settings } from './configuration.ts';
import { boundedText } from './http.ts';
import { MAX_UPSTREAM, RelayError, type Kind, type OperationResult } from './protocol.ts';

const authorizeEndpoint = 'https://openapi.baidu.com/oauth/2.0/authorize';
const tokenEndpoint = 'https://openapi.baidu.com/oauth/2.0/token';
const uinfoOrigin = 'https://pan.baidu.com';
const uinfoPath = '/rest/2.0/xpan/nas';
const requiredScopes = ['basic', 'netdisk'] as const;
const scopeValue = requiredScopes.join(',');

const tokenResponseSchema = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192).optional(),
  token_type: z.string().optional(),
  expires_in: z
    .number()
    .int()
    .positive()
    .max(365 * 86400),
  scope: z.string().max(1024).optional(),
});

const uinfoResponseSchema = z.object({
  errno: z.number().int(),
  uk: z.number().int().positive().optional(),
  baidu_name: z.string().max(512).optional(),
  netdisk_name: z.string().max(512).optional(),
});

export function baiduNetdiskAuthorizationUrl(config: Settings, state: string) {
  const url = new URL(authorizeEndpoint);
  url.search = new URLSearchParams({
    client_id: config.CLIENT_ID,
    response_type: 'code',
    scope: scopeValue,
    state,
    redirect_uri: callbackUrl(config),
    display: 'page',
  }).toString();
  return url.href;
}

function assertAllowedBaiduUrl(rawUrl: string, method: string) {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new RelayError('unexpected_endpoint', 502);
  }
  if (parsed.username || parsed.password || parsed.hash)
    throw new RelayError('unexpected_endpoint', 502);
  if (method === 'POST' && parsed.href === tokenEndpoint && !parsed.search) return;
  if (method === 'GET' && parsed.origin === uinfoOrigin && parsed.pathname === uinfoPath) {
    const keys = [...parsed.searchParams.keys()];
    if (
      keys.length === 2 &&
      parsed.searchParams.getAll('method').length === 1 &&
      parsed.searchParams.get('method') === 'uinfo' &&
      parsed.searchParams.getAll('access_token').length === 1 &&
      Boolean(parsed.searchParams.get('access_token'))
    )
      return;
  }
  throw new RelayError('unexpected_endpoint', 502);
}

async function boundedBaiduFetch(url: string, init: RequestInit) {
  assertAllowedBaiduUrl(url, (init.method ?? 'GET').toUpperCase());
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

async function fetchBaiduIdentity(accessToken: string) {
  const url = new URL(uinfoPath, uinfoOrigin);
  url.searchParams.set('method', 'uinfo');
  url.searchParams.set('access_token', accessToken);
  const response = await boundedBaiduFetch(url.href, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': 'pan.baidu.com',
    },
  });
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  }
  const parsed = uinfoResponseSchema.safeParse(raw);
  if (!parsed.success) throw new RelayError('invalid_upstream_response', 502, 'unknown');
  if (parsed.data.errno !== 0) {
    if ([-6, 110, 111, 31045].includes(parsed.data.errno))
      throw new RelayError('upstream_rejected', 502, 'rejected');
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  }
  if (!parsed.data.uk) throw new RelayError('invalid_upstream_response', 502, 'unknown');
  const uk = String(parsed.data.uk);
  const workspaceName =
    parsed.data.netdisk_name?.trim() || parsed.data.baidu_name?.trim() || '百度网盘';
  return { userId: uk, workspaceId: uk, workspaceName };
}

export async function performBaiduNetdisk(
  config: Settings,
  kind: Kind,
  credential: string,
): Promise<OperationResult> {
  if (kind === 'revoke') throw new RelayError('invalid_operation', 400, 'not_sent');
  const form = new URLSearchParams(
    kind === 'authorization'
      ? {
          grant_type: 'authorization_code',
          code: credential,
          client_id: config.CLIENT_ID,
          client_secret: config.CLIENT_SECRET,
          redirect_uri: callbackUrl(config),
        }
      : {
          grant_type: 'refresh_token',
          refresh_token: credential,
          client_id: config.CLIENT_ID,
          client_secret: config.CLIENT_SECRET,
        },
  );
  const response = await boundedBaiduFetch(tokenEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form,
  });
  let rawToken: unknown;
  try {
    rawToken = await response.json();
  } catch {
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  }
  const parsed = tokenResponseSchema.safeParse(rawToken);
  if (
    !parsed.success ||
    (parsed.data.token_type !== undefined && parsed.data.token_type.toLowerCase() !== 'bearer')
  )
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  const token = parsed.data;
  if (token.scope !== undefined) {
    const granted = new Set(token.scope.split(/[\s,]+/).filter(Boolean));
    if (!requiredScopes.every((item) => granted.has(item)))
      throw new RelayError('insufficient_scope', 403, 'rejected');
  }
  const identity = await fetchBaiduIdentity(token.access_token);
  const refreshToken = token.refresh_token ?? (kind === 'refresh' ? credential : undefined);
  return {
    accessToken: token.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt: Date.now() + token.expires_in * 1000,
    expiryKnowledge: 'known',
    tokenType: 'bearer',
    identity,
    requestedPermissionSet: 'baidu-netdisk-read-write',
    capabilitiesVerified: false,
  };
}
