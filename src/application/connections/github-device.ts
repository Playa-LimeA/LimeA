import { createDeviceCode, exchangeDeviceCode } from '@octokit/oauth-methods';
import { request } from '@octokit/request';
import { z } from 'zod';
import { ConnectionError } from '../../shared/contracts/connections.ts';
import { connectionTokenSchema, type ConnectionToken } from '../ports/connection-store.ts';

export { GITHUB_CLIENT_ID } from '../../shared/contracts/connections.ts';
import { GITHUB_CLIENT_ID } from '../../shared/contracts/connections.ts';
export const githubDeviceSchema = z.strictObject({
  device_code: z.string().min(1).max(1024),
  user_code: z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
  verification_uri: z.literal('https://github.com/login/device'),
  expires_in: z.number().int().min(1).max(1800),
  interval: z.number().int().min(1).max(300),
});
export type GithubDeviceCode = z.infer<typeof githubDeviceSchema>;
const tokenSchema = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192).optional(),
  token_type: z.literal('bearer'),
  expires_in: z.number().int().positive().max(86400).optional(),
});

/** Stateless Octokit calls. The connection service owns encrypted state and scheduling. */
export function createGithubDeviceProvider(fetcher: typeof fetch = fetch, now = Date.now) {
  const api = request.defaults({
    request: {
      fetch: (url: string | URL | Request, init?: RequestInit) =>
        fetcher(url, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.any([
            AbortSignal.timeout(15_000),
            ...(init?.signal ? [init.signal] : []),
          ]),
        }),
    },
  });
  const token = (raw: unknown): ConnectionToken => {
    const value = tokenSchema.parse(raw);
    return connectionTokenSchema.parse({
      accessToken: value.access_token,
      ...(value.refresh_token ? { refreshToken: value.refresh_token } : {}),
      tokenType: 'bearer',
      expiresAt: value.expires_in ? now() + value.expires_in * 1000 : null,
      expiryKnowledge: value.expires_in ? 'known' : 'unknown',
      identity: {},
      requestedPermissionSet: 'github-repository',
      capabilitiesVerified: false,
    });
  };
  return {
    async start(): Promise<GithubDeviceCode> {
      try {
        const result = await createDeviceCode({
          clientType: 'github-app',
          clientId: GITHUB_CLIENT_ID,
          request: api,
        });
        return githubDeviceSchema.parse(result.data);
      } catch (error) {
        const failure = error as { response?: { data?: { error?: string } } };
        if (failure.response?.data?.error === 'device_flow_disabled')
          throw new ConnectionError('connection-device-disabled');
        throw new ConnectionError('connection-device-start-failed');
      }
    },
    async poll(
      deviceCode: string,
    ): Promise<ConnectionToken | 'pending' | 'slow_down' | 'expired' | 'denied'> {
      try {
        const result = await exchangeDeviceCode({
          clientType: 'github-app',
          clientId: GITHUB_CLIENT_ID,
          code: deviceCode,
          request: api,
        });
        return token(result.data);
      } catch (error) {
        const failure = error as { response?: { data?: { error?: string } } };
        const code = failure.response?.data?.error;
        if (code === 'authorization_pending') return 'pending';
        if (code === 'slow_down') return 'slow_down';
        if (code === 'expired_token') return 'expired';
        if (code === 'access_denied') return 'denied';
        throw new ConnectionError('connection-device-outcome-unknown');
      }
    },
    async identify(value: ConnectionToken): Promise<ConnectionToken> {
      try {
        const result = await api('GET /user', {
          headers: { authorization: 'Bearer ' + value.accessToken },
        });
        const user = z
          .object({ id: z.number().int().positive(), login: z.string().min(1).max(256) })
          .parse(result.data);
        return { ...value, identity: { userId: String(user.id), workspaceName: user.login } };
      } catch {
        throw new ConnectionError('connection-profile-unavailable');
      }
    },
    async refresh(refreshToken: string): Promise<ConnectionToken> {
      try {
        // Device-flow grants refresh as public clients. No client secret belongs in the desktop.
        const result = await api('POST https://github.com/login/oauth/access_token', {
          headers: { accept: 'application/json' },
          client_id: GITHUB_CLIENT_ID,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        });
        return token(result.data);
      } catch {
        throw new ConnectionError('connection-refresh-unknown');
      }
    },
  };
}
export type GithubDeviceProvider = ReturnType<typeof createGithubDeviceProvider>;
