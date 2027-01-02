import { env, exports } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { setupNetwork } from '@msw/cloudflare';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAPTCHA_ALPHABET, CAPTCHA_LENGTH, drawCaptcha } from '../src/captcha.ts';
import { hmac } from '../src/crypto.ts';
import * as identity from '../src/identity.ts';
import worker from '../src/index.ts';
import * as store from '../src/store.ts';

const password = 'test passphrase for the account fixture';
const base = 'https://account.example';
const website = 'https://playalimea.cn';
const network = setupNetwork();
const sent: { to: string; code: string }[] = [];
let mailStatus = 200;
let address = 0;

beforeAll(async () => {
  network.enable();
  await applyD1Migrations(env.DB, (env as any).TEST_MIGRATIONS);
});
afterAll(() => network.disable());
beforeEach(async () => {
  sent.length = 0;
  mailStatus = 200;
  await env.DB.batch(
    ['sessions', 'accounts', 'challenges', 'captchas', 'login_limits'].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
  network.use(
    http.post('https://api.resend.com/emails', async ({ request }) => {
      const body = (await request.json()) as { to: string[]; text: string };
      sent.push({ to: body.to[0], code: /\d{6}/.exec(body.text)![0] });
      return HttpResponse.json({}, { status: mailStatus });
    }),
  );
});
afterEach(() => {
  network.resetHandlers();
  vi.useRealTimers();
});

type Options = { method?: string; body?: unknown; ip?: string; headers?: Record<string, string> };

async function call(path: string, options: Options = {}) {
  const { method = 'POST', body, ip = `192.0.2.${++address % 250}`, headers = {} } = options;
  const response = await exports.default.fetch(base + path, {
    method,
    headers: {
      'CF-Connecting-IP': ip,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    data: (text ? JSON.parse(text) : null) as any,
  };
}

// 图片无法在测试里识别，直接写入一张已知答案的验证码。
async function captcha(answer = 'ABCDE') {
  const captchaId = crypto.randomUUID();
  await store.addCaptcha(
    env.DB,
    captchaId,
    await hmac(env.CODE_KEY!, `captcha${captchaId}${answer}`),
    Date.now(),
  );
  return { captchaId, captchaAnswer: answer.toLowerCase() };
}

async function requestCode(
  email = 'someone@example.com',
  options: Options = {},
  purpose: store.Purpose = 'register',
) {
  return call('/v1/codes', { ...options, body: { email, purpose, ...(await captcha()) } });
}

async function register(email = 'someone@example.com', headers: Record<string, string> = {}) {
  const requested = await requestCode(email, { headers });
  expect(requested.status).toBe(200);
  return call('/v1/registrations', {
    headers,
    body: { password, challengeId: requested.data.challengeId, code: sent.at(-1)!.code },
  });
}

function login(identifier: string, value = password, headers: Record<string, string> = {}) {
  return call('/v1/sessions', { headers, body: { identifier, password: value } });
}

async function signIn(email = 'someone@example.com', headers: Record<string, string> = {}) {
  expect((await register(email, headers)).status).toBe(200);
  return login(email, password, headers);
}

const wrong = (code: string) => (code === '000000' ? '000001' : '000000');
const later = (ms: number) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + ms);
};

describe('图形验证码', () => {
  it('返回只含一条路径的图片，不带答案文本', async () => {
    const response = await call('/v1/captchas', { body: {} });
    expect(response.status).toBe(200);
    expect(response.data.image).not.toContain('<text');
    expect(response.data.image.match(/<path/g)).toHaveLength(1);
    const { answer } = drawCaptcha();
    expect(answer).toHaveLength(CAPTCHA_LENGTH);
    for (const char of answer) expect(CAPTCHA_ALPHABET).toContain(char);
    expect(CAPTCHA_ALPHABET).not.toMatch(/[0O1IL]/);
  });

  it('缺少、答错、过期或重复使用时不发信', async () => {
    const email = 'someone@example.com';
    expect((await call('/v1/codes', { body: { email } })).status).toBe(400);
    const once = await captcha();
    const bad = await call('/v1/codes', {
      body: { email, purpose: 'register', ...once, captchaAnswer: 'zzzzz' },
    });
    expect(bad.data.error).toBe('captcha_invalid');
    expect(
      (await call('/v1/codes', { body: { email, purpose: 'register', ...once } })).data.error,
    ).toBe('captcha_invalid');
    const stale = await captcha();
    later(store.CAPTCHA_TTL + 1);
    expect(
      (await call('/v1/codes', { body: { email, purpose: 'register', ...stale } })).data.error,
    ).toBe('captcha_invalid');
    expect(sent).toHaveLength(0);
  });
});

describe('登录与会话', () => {
  it('桌面端拿到令牌，用 Bearer 查询和退出', async () => {
    const session = await signIn(' Someone@Example.com ');
    expect(session.status).toBe(200);
    expect(session.data.email).toBe('someone@example.com');
    expect(session.headers.get('Set-Cookie')).toBeNull();
    const auth = { Authorization: `Bearer ${session.data.sessionToken}` };
    expect((await call('/v1/me', { method: 'GET', headers: auth })).data.email).toBe(
      'someone@example.com',
    );
    expect((await call('/v1/sessions/current', { method: 'DELETE', headers: auth })).status).toBe(
      204,
    );
    expect((await call('/v1/me', { method: 'GET', headers: auth })).status).toBe(401);
    const stored = await env.DB.prepare('SELECT token_hash FROM sessions').all();
    expect(stored.results).toHaveLength(0);
  });

  it('已注册邮箱不能覆盖旧账号', async () => {
    await signIn();
    later(store.RESEND_DELAY + 1);
    expect((await register()).data.error).toBe('already_registered');
    expect((await login('someone@example.com')).status).toBe(200);
    const accounts = await env.DB.prepare('SELECT id FROM accounts').all();
    expect(accounts.results).toHaveLength(1);
  });

  it('前 4 次输错后第 5 次输对能注册', async () => {
    const { data } = await requestCode();
    const { code } = sent[0];
    const submit = (value: string) =>
      call('/v1/registrations', { body: { password, challengeId: data.challengeId, code: value } });
    for (let i = 0; i < 4; i++) expect((await submit(wrong(code))).status).toBe(400);
    expect((await submit(code)).status).toBe(200);
  });

  it('错 5 次后第 6 次即使正确也拒绝', async () => {
    const { data } = await requestCode();
    const { code } = sent[0];
    const submit = (value: string) =>
      call('/v1/registrations', { body: { password, challengeId: data.challengeId, code: value } });
    for (let i = 0; i < 5; i++) await submit(wrong(code));
    expect((await submit(code)).data.error).toBe('code_invalid');
  });

  it('过期的验证码和过期的会话被拒绝', async () => {
    const session = await signIn();
    later(store.RESEND_DELAY + 1);
    const { data } = await requestCode();
    later(store.CODE_TTL + 1);
    const expired = await call('/v1/registrations', {
      body: { password, challengeId: data.challengeId, code: sent.at(-1)!.code },
    });
    expect(expired.data.error).toBe('code_invalid');
    later(store.SESSION_TTL);
    const headers = { Authorization: `Bearer ${session.data.sessionToken}` };
    expect((await call('/v1/me', { method: 'GET', headers })).status).toBe(401);
  });

  it('并发提交同一验证码只注册一次，不签发会话', async () => {
    const { data } = await requestCode();
    const body = { password, challengeId: data.challengeId, code: sent[0].code };
    const results = await Promise.all([1, 2, 3].map(() => call('/v1/registrations', { body })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const sessions = await env.DB.prepare('SELECT * FROM sessions').all();
    expect(sessions.results).toHaveLength(0);
    expect((await env.DB.prepare('SELECT * FROM profiles').all()).results).toHaveLength(1);
  });
});

describe('密码账号', () => {
  it.each(['register', 'reset'] as const)(
    '%s 按码点计数，7 位拒绝，8 位可设置并登录',
    async (purpose) => {
      const email = 'length@example.com';
      if (purpose === 'reset') {
        await register(email);
        later(store.RESEND_DELAY + 1);
      }
      const { data } = await requestCode(email, {}, purpose);
      const path = purpose === 'register' ? '/v1/registrations' : '/v1/password-resets';
      const submit = (value: string) =>
        call(path, {
          body: { challengeId: data.challengeId, code: sent.at(-1)!.code, password: value },
        });
      for (const invalid of ['LimeA7🐳', ' '.repeat(8), 'x'.repeat(129)]) {
        expect((await submit(invalid)).data.error).toBe('invalid_request');
      }
      const attempts = await env.DB.prepare('SELECT attempts FROM challenges WHERE id = ?')
        .bind(data.challengeId)
        .first('attempts');
      expect(attempts).toBe(0);
      const value = 'LimeA77🐳';
      const created = await submit(value);
      expect(created.status).toBe(200);
      expect((await login(created.data.userId, value)).status).toBe(200);
    },
  );

  it('允许设置并使用 128 个字符的密码', async () => {
    const { data } = await requestCode();
    const value = '🐳'.repeat(128);
    const result = await call('/v1/registrations', {
      body: { challengeId: data.challengeId, code: sent[0].code, password: value },
    });
    expect(result.status).toBe(200);
    expect((await login(result.data.userId, value)).status).toBe(200);
  });

  it('密码计算不可用时返回 503，不签发会话或覆盖原密码，恢复后可重试', async () => {
    const email = 'rpc-test@example.com';
    await register(email);
    const broken = {
      ...env,
      PASSWORDS: {
        getByName() {
          const fail = async () => {
            throw new Error('RPC failed');
          };
          return { hash: fail, verify: fail };
        },
      } as unknown as Env['PASSWORDS'],
    };
    const unavailable = async (path: string, body: object) => {
      const response = await worker.fetch(
        new Request(base + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        broken,
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: 'unavailable' });
      expect(response.headers.has('set-cookie')).toBe(false);
    };
    await unavailable('/v1/sessions', { identifier: email, password });
    expect(await env.DB.prepare('SELECT COUNT(*) FROM sessions').first('COUNT(*)')).toBe(0);
    later(61_000);
    const { data } = await requestCode(email, {}, 'reset');
    const reset = {
      challengeId: data.challengeId,
      code: sent.at(-1)!.code,
      password: password + ' new',
    };
    await unavailable('/v1/password-resets', reset);
    expect((await login(email)).status).toBe(200);
    expect((await call('/v1/password-resets', { body: reset })).status).toBe(200);
    expect((await login(email, reset.password)).status).toBe(200);
  });

  it('分配固定数字 ID，ID 与邮箱均可登录，昵称只可由本人改且允许重名', async () => {
    const { data: created } = await register();
    expect(created.userId).toMatch(/^[1-9]\d{7}$/);
    expect(created.sessionToken).toBeUndefined();
    const byId = await login(created.userId);
    expect(byId.status).toBe(200);
    expect(byId.data.hasPassword).toBe(true);
    const headers = { Authorization: 'Bearer ' + byId.data.sessionToken };
    const rename = (nickname: string, h: Record<string, string> = {}) =>
      call('/v1/me', { method: 'PATCH', body: { nickname }, headers: h });
    expect((await rename('新名字')).status).toBe(401);
    expect((await rename('   ', headers)).status).toBe(400);
    expect((await rename(' 小青柠 ', headers)).data.nickname).toBe('小青柠');
    expect((await call('/v1/me', { method: 'GET', headers })).data.nickname).toBe('小青柠');
    expect((await login('SOMEONE@example.com')).data).toMatchObject({
      nickname: '小青柠',
      userId: created.userId,
    });
    expect((await login('小青柠')).status).toBe(400);
    const another = await signIn('else@example.com');
    expect(another.data.userId).not.toEqual(created.userId);
    expect(
      (await rename('小青柠', { Authorization: 'Bearer ' + another.data.sessionToken })).status,
    ).toBe(200);
    expect((await rename('新名字', headers)).status).toBe(200);
    expect((await login(another.data.userId)).data.nickname).toBe('小青柠');
  });

  it('验证码不能直接登录或跨用途，重置密码使旧密码、会话和并发旧凭据失效', async () => {
    const first = await signIn();
    const before = await identity.findCredentials(env.DB, first.data.userId);
    later(store.RESEND_DELAY + 1);
    const { data } = await requestCode('someone@example.com', {}, 'reset');
    const code = { challengeId: data.challengeId, code: sent.at(-1)!.code };
    const body = { ...code, password: password + ' NEW' };
    expect((await call('/v1/sessions', { body: code })).status).toBe(400);
    expect((await call('/v1/registrations', { body })).data.error).toBe('code_invalid');
    expect((await call('/v1/password-resets', { body })).data.userId).toBe(first.data.userId);
    expect((await call('/v1/password-resets', { body })).data.error).toBe('code_invalid');
    expect(
      await identity.openSession(env.DB, before!.id, before!.password_hash!, crypto.randomUUID()),
    ).toBeNull();
    expect(
      (
        await call('/v1/me', {
          method: 'GET',
          headers: { Authorization: 'Bearer ' + first.data.sessionToken },
        })
      ).status,
    ).toBe(401);
    expect((await login(first.data.userId)).data.error).toBe('invalid_credentials');
    expect((await login(first.data.userId, body.password)).status).toBe(200);
  });

  it('只有验证邮箱后才提示未注册，找回不能新建账号', async () => {
    const { data } = await requestCode('unknown@example.com', {}, 'reset');
    const body = { challengeId: data.challengeId, code: sent[0].code, password };
    expect((await call('/v1/password-resets', { body })).data.error).toBe('not_registered');
    expect((await login('unknown@example.com')).data.error).toBe('invalid_credentials');
    expect((await env.DB.prepare('SELECT id FROM accounts').all()).results).toHaveLength(0);
  });

  it('注册用途不能重置密码，拒绝短密码，昵称可选，密码不出现在响应中', async () => {
    const { data } = await requestCode();
    const body = { challengeId: data.challengeId, code: sent[0].code, password };
    expect((await call('/v1/password-resets', { body })).data.error).toBe('code_invalid');
    expect((await call('/v1/registrations', { body: { ...body, password: 'short' } })).status).toBe(
      400,
    );
    const result = await call('/v1/registrations', { body: { ...body, nickname: '青柠汽水' } });
    expect(result.data.nickname).toBe('青柠汽水');
    const response = await login(result.data.userId);
    expect(response.data.nickname).toBe('青柠汽水');
    expect(JSON.stringify(response.data)).not.toContain('password');
  });

  it('ID 和邮箱共享登录限额，来源限额独立，过期恢复', async () => {
    const created = await register();
    await login(created.data.userId);
    await login('someone@example.com');
    expect(await env.DB.prepare('SELECT max(hits) AS n FROM login_limits').first('n')).toBe(2);
    const now = Date.now();
    for (let i = 0; i < 8; i++)
      expect(await identity.allowLogin(env.DB, 'ip', 'same', now)).toBe(true);
    expect(await identity.allowLogin(env.DB, 'other-ip', 'same', now)).toBe(false);
    for (let i = 0; i < 12; i++)
      expect(await identity.allowLogin(env.DB, 'ip', 'other' + i, now)).toBe(true);
    expect(await identity.allowLogin(env.DB, 'ip', 'next', now)).toBe(false);
    expect(await identity.allowLogin(env.DB, 'ip', 'same', now + store.MINUTE)).toBe(true);
  });
});

describe('发码限流', () => {
  const challenges = async () =>
    (await env.DB.prepare('SELECT * FROM challenges').all()).results.length;

  it('重发后旧码失效', async () => {
    const first = await requestCode();
    later(store.RESEND_DELAY + 1);
    await requestCode();
    const old = await call('/v1/registrations', {
      body: { password, challengeId: first.data.challengeId, code: sent[0].code },
    });
    expect(old.data.error).toBe('code_invalid');
  });

  it('60 秒内重发被拒绝，旧码仍然可用', async () => {
    const first = await requestCode();
    const again = await requestCode();
    expect(again.status).toBe(429);
    expect(again.headers.get('Retry-After')).toBe('60');
    const ok = await call('/v1/registrations', {
      body: { password, challengeId: first.data.challengeId, code: sent[0].code },
    });
    expect(ok.status).toBe(200);
  });

  it('并发发码不突破限额', async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => requestCode()));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await challenges()).toBe(1);
  });

  it('邮箱、IP 和全站上限生效', async () => {
    const add = (email: string, ipMac: string, now = Date.now()) =>
      store.addChallenge(env.DB, {
        id: crypto.randomUUID(),
        email,
        ipMac,
        purpose: 'register',
        codeMac: 'x',
        now,
      });
    const start = Date.now() - 60 * store.MINUTE;
    for (let i = 0; i < store.LIMITS.emailPerDay; i++)
      expect(await add('a@example.com', `e${i}`, start + i * 2 * store.MINUTE)).toBe(true);
    expect(await add('a@example.com', 'other')).toBe(false);
    for (let i = 0; i < store.LIMITS.ipPerDay; i++)
      expect(await add(`ip${i}@example.com`, 'same')).toBe(true);
    expect(await add('next@example.com', 'same')).toBe(false);
    for (let i = await challenges(); i < store.LIMITS.siteDay; i++)
      expect(await add(`s${i}@example.com`, `s${i}`)).toBe(true);
    expect(await add('last@example.com', 'last')).toBe(false);
  });

  it('发信失败返回 502，验证码作废但计入限额', async () => {
    mailStatus = 500;
    const failed = await requestCode();
    expect(failed.status).toBe(502);
    expect(failed.data.error).toBe('mail_failed');
    const row = await env.DB.prepare('SELECT revoked_at FROM challenges').first<number>(
      'revoked_at',
    );
    expect(row).not.toBeNull();
    expect((await requestCode()).status).toBe(429);
  });
});

describe('网页来源', () => {
  const origin = { Origin: website };

  it('网页只收到 HttpOnly Cookie，响应体没有令牌', async () => {
    const session = await signIn('someone@example.com', origin);
    expect(session.data.sessionToken).toBeUndefined();
    expect(session.headers.get('Access-Control-Allow-Origin')).toBe(website);
    expect(session.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    const cookie = session.headers.get('Set-Cookie')!;
    for (const part of ['__Host-session=', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
      expect(cookie).toContain(part);
    expect(cookie).not.toContain('Domain');
    const pair = cookie.split(';')[0];
    const token = pair.split('=')[1];
    const me = await call('/v1/me', { method: 'GET', headers: { ...origin, Cookie: pair } });
    expect(me.status).toBe(200);

    // 两类客户端的凭据不能互换。
    const bearer = { ...origin, Authorization: `Bearer ${token}` };
    expect((await call('/v1/me', { method: 'GET', headers: bearer })).status).toBe(401);
    expect((await call('/v1/me', { method: 'GET', headers: { Cookie: pair } })).status).toBe(401);

    const out = await call('/v1/sessions/current', {
      method: 'DELETE',
      headers: { ...origin, Cookie: pair },
    });
    expect(out.status).toBe(204);
    expect(out.headers.get('Set-Cookie')).toContain('Max-Age=0');
    const after = await call('/v1/me', { method: 'GET', headers: { ...origin, Cookie: pair } });
    expect(after.status).toBe(401);
    // 错误响应也带 CORS 头，页面才读得到错误码。
    expect(after.headers.get('Access-Control-Allow-Origin')).toBe(website);
    const again = await call('/v1/sessions/current', {
      method: 'DELETE',
      headers: { ...origin, Cookie: pair },
    });
    expect(again.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });

  it('官网凭会话修改昵称，刷新后昵称已保存且 ID 不变', async () => {
    const session = await signIn('nickname@example.com', origin);
    const headers = { ...origin, Cookie: session.headers.get('Set-Cookie')!.split(';')[0] };
    const body = { nickname: '  小镇居民  ' };
    const change = await call('/v1/me', { method: 'PATCH', headers, body });
    expect(change.data).toEqual({ nickname: '小镇居民' });
    const me = await call('/v1/me', { method: 'GET', headers });
    expect(me.data).toMatchObject({ nickname: '小镇居民', userId: session.data.userId });
    const other = await call('/v1/me', { method: 'PATCH', headers: origin, body });
    expect(other.status).toBe(401);
  });

  it('拒绝其他来源', async () => {
    for (const value of ['https://oauth.playalimea.cn', 'https://evil.example', 'null']) {
      const response = await call('/v1/captchas', { body: {}, headers: { Origin: value } });
      expect(response.status).toBe(403);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
  });

  it('回应预检请求', async () => {
    const response = await call('/v1/sessions/current', { method: 'OPTIONS', headers: origin });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, PATCH, DELETE');
    expect(response.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type');
  });

  it('POST 只接受 JSON', async () => {
    const response = await call('/v1/captchas', { headers: origin });
    expect(response.status).toBe(415);
  });
});

it('定时清理只删除过期数据', async () => {
  await signIn();
  await store.purge(env.DB, Date.now() + store.SESSION_TTL + 1);
  for (const table of ['sessions', 'challenges', 'captchas'])
    expect((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results).toHaveLength(0);
  expect((await env.DB.prepare('SELECT * FROM accounts').all()).results).toHaveLength(1);
});
