import { z } from 'zod';
import { CAPTCHA_LENGTH, drawCaptcha } from './captcha.ts';
import { hmac, randomInt, randomToken, sha256 } from './crypto.ts';
import { ApiError, readBody, readCookie, sessionCookie } from './http.ts';
import { sendCode } from './mailer.ts';
import * as store from './store.ts';
import * as identity from './identity.ts';
import { withPasswordObject } from './password-object.ts';
export { PasswordObject } from './password-object.ts';

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const codeRequest = z.strictObject({
  email,
  purpose: z.enum(['register', 'reset']),
  captchaId: z.uuid(),
  captchaAnswer: z.string().trim().length(CAPTCHA_LENGTH),
});
const nickname = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) =>
      [...value].length <= 24 &&
      !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(value) &&
      /[^\s\p{Cf}]/u.test(value),
  );
const password = z.string().refine((value) => {
  const size = [...value].length;
  return size >= 15 && size <= 128 && !!value.trim();
});
const passwordRequest = z.strictObject({
  password,
  challengeId: z.uuid(),
  code: z.string().regex(/^\d{6}$/),
});

const registrationRequest = passwordRequest.extend({ nickname: nickname.optional() });
const sessionRequest = z.strictObject({
  identifier: z.union([
    email,
    z
      .string()
      .trim()
      .regex(/^[1-9]\d{7}$/),
  ]),
  password: z.string().min(1).max(256),
});
const profileRequest = z.strictObject({ nickname });

function matches(expected: string | null, supplied: string) {
  const encoder = new TextEncoder();
  return (
    expected !== null &&
    crypto.subtle.timingSafeEqual(encoder.encode(expected), encoder.encode(supplied))
  );
}

const captchaMac = (env: Ready, id: string, answer: string) =>
  hmac(env.CODE_KEY, `captcha${id}${answer.toUpperCase()}`);

/** 首次部署模式不声明密钥，进入路由前要确认两把密钥都在。 */
type Ready = Env & { CODE_KEY: string; IP_KEY: string };
const isReady = (env: Env): env is Ready => !!env.CODE_KEY && !!env.IP_KEY;

type Reply = { status?: number; body?: unknown; cookie?: string };

/** web 为 true 表示请求带 Origin，且已确认来自官网。 */
async function route(request: Request, env: Ready, web: boolean): Promise<Reply> {
  const path = new URL(request.url).pathname;
  const method = request.method;
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unavailable';
  const now = Date.now();
  if (!(await env.REQUEST_LIMIT.limit({ key: ip })).success)
    throw new ApiError('rate_limited', 429);

  if (method === 'POST' && path === '/v1/captchas') {
    if (!(await env.CAPTCHA_LIMIT.limit({ key: ip })).success)
      throw new ApiError('rate_limited', 429);
    await readBody(request, z.strictObject({}));
    const { answer, svg } = drawCaptcha();
    const captchaId = crypto.randomUUID();
    await store.addCaptcha(env.DB, captchaId, await captchaMac(env, captchaId, answer), now);
    return { body: { captchaId, image: svg } };
  }

  if (method === 'POST' && path === '/v1/codes') {
    const input = await readBody(request, codeRequest);
    const expected = await store.takeCaptcha(env.DB, input.captchaId, now);
    if (!matches(expected, await captchaMac(env, input.captchaId, input.captchaAnswer)))
      throw new ApiError('captcha_invalid');
    const challengeId = crypto.randomUUID();
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    const added = await store.addChallenge(env.DB, {
      id: challengeId,
      email: input.email,
      purpose: input.purpose,
      ipMac: await hmac(env.IP_KEY, ip),
      codeMac: await hmac(env.CODE_KEY, challengeId + code),
      now,
    });
    if (!added) throw new ApiError('rate_limited', 429);
    try {
      await sendCode(env, input.email, code, input.purpose);
    } catch (error) {
      // 只记状态码或错误类型（如 mail_status_403、TimeoutError），不含收件人和验证码。
      const reason = error instanceof Error && error.message.startsWith('mail_status_');
      console.warn(
        JSON.stringify({
          event: 'mail_failed',
          reason: reason ? error.message : error instanceof Error ? error.name : 'unknown',
        }),
      );
      await store.revokeChallenge(env.DB, challengeId, now);
      throw new ApiError('mail_failed', 502);
    }
    return { body: { challengeId, resendAt: now + store.RESEND_DELAY } };
  }

  if (method === 'POST' && (path === '/v1/registrations' || path === '/v1/password-resets')) {
    const purpose = path === '/v1/registrations' ? 'register' : 'reset';
    const input = await readBody(
      request,
      purpose === 'register' ? registrationRequest : passwordRequest,
    );
    const expected = await store.claimAttempt(env.DB, input.challengeId, purpose, now);
    if (!matches(expected, await hmac(env.CODE_KEY, input.challengeId + input.code)))
      throw new ApiError('code_invalid');
    const hash = await withPasswordObject(env, 'challenge:' + input.challengeId, (object) =>
      object.hash(input.password),
    );
    const name = 'nickname' in input && typeof input.nickname === 'string' ? input.nickname : null;
    const result =
      purpose === 'register'
        ? await identity.register(env.DB, input.challengeId, hash, name)
        : await identity.resetPassword(env.DB, input.challengeId, hash);
    return { body: result };
  }

  if (method === 'POST' && path === '/v1/sessions') {
    const { identifier, password } = await readBody(request, sessionRequest);
    const user = await identity.findCredentials(env.DB, identifier);
    const accountKey = await hmac(env.IP_KEY, 'login-account:' + (user?.id ?? identifier));
    const allowed = await identity.allowLogin(
      env.DB,
      await hmac(env.IP_KEY, 'login-ip:' + ip),
      accountKey,
      now,
    );
    if (!allowed) throw new ApiError('rate_limited', 429);
    const valid = await withPasswordObject(env, 'login:' + accountKey, (object) =>
      object.verify(password, user?.password_hash ?? null),
    );
    if (!valid || !user?.password_hash) throw new ApiError('invalid_credentials', 401);
    const token = randomToken();
    const session = await identity.openSession(
      env.DB,
      user.id,
      user.password_hash,
      await sha256(token),
    );
    if (!session) throw new ApiError('invalid_credentials', 401);
    // 网页脚本拿不到令牌；只有不带 Origin 的客户端从响应体读取。
    return web
      ? { body: session, cookie: sessionCookie(env.WEB_ORIGIN, token) }
      : { body: { sessionToken: token, ...session } };
  }

  // 网页只认 Cookie，桌面端只认 Bearer。
  const token = web
    ? readCookie(request, env.WEB_ORIGIN)
    : /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('Authorization') ?? '')?.[1];

  if (method === 'GET' && path === '/v1/me') {
    const session = token ? await identity.renewSession(env.DB, await sha256(token), now) : null;
    if (!session) throw new ApiError('unauthorized', 401);
    return { body: session, cookie: web ? sessionCookie(env.WEB_ORIGIN, token!) : undefined };
  }

  if (method === 'PATCH' && path === '/v1/me') {
    if (!token) throw new ApiError('unauthorized', 401);
    const { nickname } = await readBody(request, profileRequest);
    return { body: await identity.rename(env.DB, await sha256(token), nickname) };
  }

  if (method === 'DELETE' && path === '/v1/sessions/current') {
    if (token) await store.endSession(env.DB, await sha256(token));
    return { status: 204, cookie: web ? sessionCookie(env.WEB_ORIGIN, '', 0) : undefined };
  }

  throw new ApiError('not_found', 404);
}

export default {
  async fetch(request, env): Promise<Response> {
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      Vary: 'Origin',
    });
    const origin = request.headers.get('Origin');
    if (origin !== null) {
      if (origin !== env.WEB_ORIGIN)
        return Response.json({ error: 'invalid_origin' }, { status: 403, headers });
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Credentials', 'true');
      if (request.method === 'OPTIONS') {
        headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE');
        headers.set('Access-Control-Allow-Headers', 'Content-Type');
        headers.set('Access-Control-Max-Age', '600');
        return new Response(null, { status: 204, headers });
      }
    }
    try {
      if (!isReady(env)) throw new ApiError('unavailable', 503);
      const reply = await route(request, env, origin !== null);
      if (reply.cookie) headers.set('Set-Cookie', reply.cookie);
      return reply.status === 204
        ? new Response(null, { status: 204, headers })
        : Response.json(reply.body, { status: reply.status ?? 200, headers });
    } catch (error) {
      const failure = error instanceof ApiError ? error : new ApiError('internal_error', 500);
      // 只记错误码，异常内容可能带邮箱。
      if (failure.status >= 500)
        console.warn(JSON.stringify({ event: 'request_failed', code: failure.code }));
      if (failure.status === 429) headers.set('Retry-After', '60');
      return Response.json({ error: failure.code }, { status: failure.status, headers });
    }
  },

  async scheduled(_controller, env): Promise<void> {
    await store.purge(env.DB, Date.now());
  },
} satisfies ExportedHandler<Env>;
