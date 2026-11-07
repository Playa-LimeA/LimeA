import * as oauth from 'oauth4webapi';
import { z } from 'zod';
import { callbackUrl, type Settings } from './configuration.ts';
import { fingerprint } from './crypto.ts';
import { boundedText } from './http.ts';
import { MAX_UPSTREAM, RelayError, type Kind, type OperationResult } from './protocol.ts';

const google: oauth.AuthorizationServer = {
  issuer: 'https://accounts.google.com',
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  revocation_endpoint: 'https://oauth2.googleapis.com/revoke',
};
const scope = 'https://www.googleapis.com/auth/gmail.modify';
const profileUrl = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
const verifier = (config: Settings, state: string) =>
  fingerprint(config.FINGERPRINT_KEY, ['google-pkce-v1', state]);

export async function googleAuthorizationUrl(config: Settings, state: string) {
  const url = new URL(google.authorization_endpoint!);
  url.search = new URLSearchParams({
    client_id: config.CLIENT_ID,
    redirect_uri: callbackUrl(config),
    response_type: 'code',
    state,
    scope,
    access_type: 'offline',
    prompt: 'consent',
    code_challenge_method: 'S256',
    code_challenge: await oauth.calculatePKCECodeChallenge(await verifier(config, state)),
  }).toString();
  return url.href;
}

async function boundedGoogleFetch(url: string, init: RequestInit) {
  if (![google.token_endpoint, google.revocation_endpoint, profileUrl].includes(url))
    throw new RelayError('unexpected_endpoint', 502);
  const response = await fetch(url, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  const body = await boundedText(response.body, MAX_UPSTREAM);
  if (!response.ok)
    throw new RelayError(
      response.status >= 400 && response.status < 500
        ? 'upstream_rejected'
        : 'upstream_outcome_unknown',
      502,
      response.status >= 400 && response.status < 500 ? 'rejected' : 'unknown',
    );
  return new Response(body, { status: response.status, headers: response.headers });
}

export async function performGoogle(
  config: Settings,
  kind: Kind,
  credential: string,
  state?: string,
): Promise<OperationResult> {
  if (kind === 'revoke') {
    await boundedGoogleFetch(google.revocation_endpoint!, {
      method: 'POST',
      body: new URLSearchParams({ token: credential }),
    });
    return { revoked: true };
  }
  const client = { client_id: config.CLIENT_ID };
  const authentication = oauth.ClientSecretPost(config.CLIENT_SECRET);
  const options = { [oauth.customFetch]: boundedGoogleFetch };
  let token: oauth.TokenEndpointResponse;
  if (kind === 'authorization') {
    if (!state) throw new RelayError('invalid_callback');
    const params = oauth.validateAuthResponse(
      google,
      client,
      new URLSearchParams({ code: credential, state }),
      state,
    );
    const response = await oauth.authorizationCodeGrantRequest(
      google,
      client,
      authentication,
      params,
      callbackUrl(config),
      await verifier(config, state),
      options,
    );
    token = await oauth.processAuthorizationCodeResponse(google, client, response);
  } else {
    const response = await oauth.refreshTokenGrantRequest(
      google,
      client,
      authentication,
      credential,
      options,
    );
    token = await oauth.processRefreshTokenResponse(google, client, response);
  }
  if (
    !token.expires_in ||
    token.token_type !== 'bearer' ||
    token.access_token.length > 8192 ||
    (token.refresh_token?.length ?? 0) > 8192 ||
    (kind === 'authorization' && !token.refresh_token)
  )
    throw new RelayError('invalid_upstream_response', 502, 'unknown');
  if (
    (kind === 'authorization' || token.scope !== undefined) &&
    !token.scope?.split(' ').includes(scope)
  )
    throw new RelayError('insufficient_scope', 403, 'rejected');
  let identity = {};
  if (kind === 'authorization') {
    const profile = await boundedGoogleFetch(profileUrl, {
      headers: { Authorization: 'Bearer ' + token.access_token },
    });
    const account = z.object({ emailAddress: z.email().max(320) }).parse(await profile.json());
    identity = { emailAddress: account.emailAddress };
  }
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? credential,
    expiresAt: Date.now() + token.expires_in * 1000,
    expiryKnowledge: 'known',
    tokenType: 'bearer',
    identity,
    requestedPermissionSet: 'gmail-modify',
    capabilitiesVerified: false,
  };
}
