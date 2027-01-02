import { env, exports } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { hmac, sha256, randomToken } from '../src/crypto.ts';
import * as store from '../src/store.ts';

it('升级原邮箱账号时旧会话和编号不变，旧码作废，找回后可用新 ID 登录', async () => {
  const migrations = (env as any).TEST_MIGRATIONS;
  await applyD1Migrations(env.DB, migrations.slice(0, 1));
  const now = Date.now();
  const token = randomToken();
  const email = 'legacy@example.com';
  const legacyCode = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO accounts VALUES (?,?,?)').bind('original', email, now),
    env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(
      await sha256(token),
      'original',
      now + store.SESSION_TTL,
    ),
    env.DB.prepare(
      'INSERT INTO challenges(id,email,ip_mac,code_mac,created_at,expires_at) VALUES (?,?,?,?,?,?)',
    ).bind(
      legacyCode,
      email,
      'ip',
      await hmac(env.CODE_KEY!, legacyCode + '123456'),
      now - 120000,
      now + store.CODE_TTL,
    ),
  ]);
  await applyD1Migrations(env.DB, migrations);
  const url = 'https://account.example/v1/';
  const me = () =>
    exports.default.fetch(url + 'me', { headers: { Authorization: 'Bearer ' + token } });
  const profile = await (await me()).json<{ hasPassword: boolean; userId: string }>();
  expect(profile).toMatchObject({ email, hasPassword: false, userId: '10000000' });
  const password = 'test password for migration';
  const post = (path: string, body: object) =>
    exports.default.fetch(url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect(
    (await post('password-resets', { challengeId: legacyCode, code: '123456', password })).status,
  ).toBe(400);
  expect((await post('sessions', { identifier: profile.userId, password })).status).toBe(401);
  const id = crypto.randomUUID();
  await store.addChallenge(env.DB, {
    id,
    email,
    ipMac: 'test',
    codeMac: await hmac(env.CODE_KEY!, id + '123456'),
    now: Date.now(),
    purpose: 'reset',
  });
  expect(
    (await post('password-resets', { challengeId: id, code: '123456', password })).status,
  ).toBe(200);
  expect((await me()).status).toBe(401);
  const login = await post('sessions', { identifier: profile.userId, password });
  expect(await login.json()).toMatchObject({ email, userId: profile.userId, hasPassword: true });
  expect(await env.DB.prepare('SELECT id FROM accounts').first('id')).toBe('original');
});
