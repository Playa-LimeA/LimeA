import { settings } from './configuration.ts';
import { digest } from './crypto.ts';
import { callbackPage, json, requestBody } from './http.ts';
import {
  authorizationSchema,
  tokenOperationSchema,
  ackSchema,
  proofSchema,
  idSchema,
  parse,
  RelayError,
  PROTOCOL_VERSION,
} from './protocol.ts';
export { OAuthTransaction } from './transaction.ts';

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);
    const isCallback = /^\/v1\/registrations\/[a-z0-9-]+\/callback$/.test(url.pathname);
    try {
      if (url.pathname === '/health' && request.method === 'GET') {
        let ready = false;
        try {
          ready = settings(env).DISPATCH_ENABLED === 'true';
        } catch {
          /* Bootstrap is intentionally closed. */
        }
        return json({ protocolVersion: PROTOCOL_VERSION, status: ready ? 'ready' : 'disabled' });
      }
      if (url.href.length > 4096) throw new RelayError('invalid_request', 414);
      if (!['GET', 'POST'].includes(request.method))
        throw new RelayError('method_not_allowed', 405);
      // CF-Connecting-IP is supplied by Cloudflare, not a client-selected forwarding header.
      const source = await digest(request.headers.get('CF-Connecting-IP') ?? 'unavailable');
      if (!(await env.REQUEST_LIMIT.limit({ key: source })).success)
        throw new RelayError('rate_limited', 429);
      const scoped = /^\/v1\/registrations\/([a-z0-9-]+)\//.exec(url.pathname)?.[1];
      const config = settings(env, scoped);
      if (url.origin !== config.PUBLIC_ORIGIN) throw new RelayError('invalid_origin', 403);
      if (request.headers.has('Origin') && request.headers.get('Origin') !== config.PUBLIC_ORIGIN)
        throw new RelayError('invalid_origin', 403);
      const route = url.pathname.match(
        /^\/v1\/registrations\/([a-z0-9-]+)\/(authorizations|token-operations|callback)$/,
      );
      if (route) {
        if (route[1] !== config.REGISTRATION_ID) throw new RelayError('unknown_registration', 404);
        const object = (id: string) =>
          ctx.exports.OAuthTransaction.getByName(
            `${config.STORAGE_EPOCH}:${config.REGISTRATION_ID}:${id}`,
          );
        if (route[2] === 'callback') {
          if (request.method !== 'GET') throw new RelayError('method_not_allowed', 405);
          const allowed = ['state', 'code', 'error', 'error_description'];
          if (scoped === 'google') allowed.push('scope', 'authuser', 'prompt', 'hd', 'iss');
          if (scoped === 'dida365') allowed.push('iss');
          const expectedIss =
            scoped === 'google'
              ? 'https://accounts.google.com'
              : scoped === 'dida365'
                ? 'https://dida365.com'
                : undefined;
          if (
            url.searchParams.has('iss') &&
            (!expectedIss || url.searchParams.get('iss') !== expectedIss)
          )
            throw new RelayError('invalid_callback');
          for (const key of url.searchParams.keys()) {
            if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1)
              throw new RelayError('invalid_callback');
          }
          const state = url.searchParams.get('state') ?? '';
          const match = state.match(/^(a\.[0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/);
          const code = url.searchParams.get('code');
          const error = url.searchParams.get('error');
          if (
            !match ||
            !!code === !!error ||
            (code !== null && (code.length < 1 || code.length > 2048)) ||
            (error !== null && (error.length < 1 || error.length > 128)) ||
            (url.searchParams.has('code') && url.searchParams.has('error'))
          )
            throw new RelayError('invalid_callback');
          if (!(await env.TRANSACTION_LIMIT.limit({ key: match[1] })).success)
            throw new RelayError('rate_limited', 429);
          const response = await object(match[1]).handle(
            {
              action: 'callback',
              state,
              code: code ?? undefined,
              denied: !!error,
            },
            config.REGISTRATION_ID,
          );
          return callbackPage(response.ok);
        }
        if (request.method !== 'POST') throw new RelayError('method_not_allowed', 405);
        if (url.search) throw new RelayError('invalid_request');
        if (
          !(await env.CREATE_LIMIT.limit({ key: source })).success ||
          !(await env.REGISTRATION_LIMIT.limit({ key: config.REGISTRATION_ID })).success
        )
          throw new RelayError('rate_limited', 429);
        const body = await requestBody(request);
        if (route[2] === 'authorizations') {
          const input = parse(authorizationSchema, body);
          if (input.permissionSet !== config.permissionSet) throw new RelayError('invalid_request');
          return await object(`a.${input.requestId}`).handle(
            { action: 'authorize', input },
            config.REGISTRATION_ID,
          );
        }
        if (config.REGISTRATION_ID === 'dida365')
          throw new RelayError('invalid_operation', 400, 'not_sent');
        const input = parse(tokenOperationSchema, body);
        if (config.REGISTRATION_ID === 'baidu-netdisk' && input.operation === 'revoke')
          throw new RelayError('invalid_operation', 400, 'not_sent');
        return await object(`t.${input.requestId}`).handle(
          { action: 'token', input },
          config.REGISTRATION_ID,
        );
      }
      const accessPath = scoped
        ? url.pathname.replace('/v1/registrations/' + scoped + '/', '/v1/')
        : url.pathname;
      const access = accessPath.match(
        /^\/v1\/(authorizations|token-operations)\/([^/]+)\/(result|ack|cancel)$/,
      );
      if (!access) throw new RelayError('not_found', 404);
      if (request.method !== 'POST') throw new RelayError('method_not_allowed', 405);
      if (url.search) throw new RelayError('invalid_request');
      const id = parse(idSchema, access[2]);
      if (
        (access[1] === 'authorizations') !== id.startsWith('a.') ||
        (access[1] === 'token-operations' && access[3] === 'cancel')
      )
        throw new RelayError('not_found', 404);
      const action = access[3] as 'result' | 'ack' | 'cancel';
      if (!(await env.TRANSACTION_LIMIT.limit({ key: id })).success)
        throw new RelayError('rate_limited', 429);
      const input = parse(action === 'ack' ? ackSchema : proofSchema, await requestBody(request));
      const stub = ctx.exports.OAuthTransaction.getByName(
        `${config.STORAGE_EPOCH}:${config.REGISTRATION_ID}:${id}`,
      );
      return await stub.handle(
        {
          action,
          verifier: input.deliveryVerifier,
          resultVersion: 'resultVersion' in input ? String(input.resultVersion) : undefined,
        },
        config.REGISTRATION_ID,
      );
    } catch (error) {
      const failure =
        error instanceof RelayError ? error : new RelayError('internal_error', 500, 'unknown');
      console.warn(JSON.stringify({ event: 'request_rejected', requestId, code: failure.code }));
      if (isCallback) return callbackPage(false);
      return json(
        { error: failure.code, certainty: failure.certainty, requestId },
        failure.status,
        failure.status === 429 ? { 'Retry-After': '60' } : {},
      );
    }
  },
} satisfies ExportedHandler<Env>;
