import { Client, isNotionClientError } from '@notionhq/client';
import { z } from 'zod';
import { callbackUrl, type Settings } from './configuration.ts';
import { boundedText } from './http.ts';
import {
  MAX_UPSTREAM,
  RelayError,
  type Kind,
  type OperationResult,
  type TokenResult,
} from './protocol.ts';

const responseSchema = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192).optional(),
  token_type: z.string().optional(),
  expires_in: z
    .number()
    .positive()
    .max(365 * 86400)
    .optional(),
  bot_id: z.string().max(256).optional(),
  workspace_id: z.string().max(256).optional(),
  workspace_name: z.string().max(1024).nullable().optional(),
  owner: z.object({ user: z.object({ id: z.string().max(256) }).optional() }).optional(),
});
export function authorizationUrl(config: Settings, state: string) {
  const url = new URL('https://api.notion.com/v1/oauth/authorize');
  url.search = new URLSearchParams({
    client_id: config.NOTION_CLIENT_ID,
    response_type: 'code',
    owner: 'user',
    redirect_uri: callbackUrl(config),
    state,
  }).toString();
  return url.toString();
}
export function normalizeToken(value: unknown, refresh: boolean): TokenResult {
  const parsed = responseSchema.safeParse(value);
  if (
    !parsed.success ||
    (refresh && !parsed.data.refresh_token) ||
    (parsed.data.token_type && parsed.data.token_type.toLowerCase() !== 'bearer')
  )
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  const data = parsed.data;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    tokenType: 'bearer',
    expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : null,
    expiryKnowledge: data.expires_in ? 'known' : 'unknown',
    identity: {
      botId: data.bot_id,
      workspaceId: data.workspace_id,
      workspaceName: data.workspace_name ?? undefined,
      userId: data.owner?.user?.id,
    },
    requestedPermissionSet: 'notion-read',
    capabilitiesVerified: false,
  };
}
export async function performNotion(
  config: Settings,
  kind: Kind,
  credential: string,
): Promise<OperationResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  const client = new Client({
    notionVersion: '2026-03-11',
    retry: false,
    timeoutMs: 11_000,
    // This SDK executes only in the server-side Worker, never in a browser bundle.
    dangerouslyAllowBrowser: true,
    logger: () => {},
    fetch: async (url, init) => {
      if (
        ![
          'https://api.notion.com/v1/oauth/token',
          'https://api.notion.com/v1/oauth/revoke',
        ].includes(url)
      )
        throw new Error('unexpected_endpoint');
      const response = await fetch(url, {
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        throw new Error('upstream_redirect');
      }
      const text = await boundedText(response.body, MAX_UPSTREAM);
      return new Response(text, { status: response.status, headers: response.headers });
    },
  });
  const auth = { client_id: config.NOTION_CLIENT_ID, client_secret: config.NOTION_CLIENT_SECRET };
  try {
    if (kind === 'revoke') {
      await client.oauth.revoke({ ...auth, token: credential });
      return { revoked: true };
    }
    const response = await client.oauth.token(
      kind === 'authorization'
        ? {
            ...auth,
            grant_type: 'authorization_code',
            code: credential,
            redirect_uri: callbackUrl(config),
          }
        : { ...auth, grant_type: 'refresh_token', refresh_token: credential },
    );
    return normalizeToken(response, kind === 'refresh');
  } catch (error) {
    if (
      isNotionClientError(error) &&
      'status' in error &&
      Number(error.status) >= 400 &&
      Number(error.status) < 500
    ) {
      // Do not expose message/body/request headers from SDK errors.
      throw new RelayError('upstream_rejected', 502, 'rejected');
    }
    throw new RelayError('upstream_outcome_unknown', 502, 'unknown');
  } finally {
    clearTimeout(timer);
  }
}
