import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/password.ts';
import { withPasswordObject } from '../src/password-object.ts';

describe('密码存储', () => {
  it('使用独立随机盐，保留空格和非 ASCII 字符，空记录不能通过', async () => {
    const password = ' 测试用的一段密码短语 2027 🐋 ';
    const a = await hashPassword(password);
    const b = await hashPassword(password);
    expect(a).not.toContain(password);
    expect(a).not.toEqual(b);
    expect(await verifyPassword(password, a)).toBe(true);
    expect(await verifyPassword(password.trim(), a)).toBe(false);
    expect(await verifyPassword(password, null)).toBe(false);
  });

  it('注册和登录使用不同的对象，RPC 与原有密码记录双向兼容', async () => {
    const password = 'LimeA test passphrase 你好';
    const oldRecord = await hashPassword(password);
    const record = await withPasswordObject(env, 'challenge:test', (stub) => stub.hash(password));
    expect(await verifyPassword(password, record)).toBe(true);
    for (const hash of [oldRecord, record]) {
      expect(
        await withPasswordObject(env, 'login:test', (stub) => stub.verify(password, hash)),
      ).toBe(true);
    }
    expect(
      await withPasswordObject(env, 'login:unknown', (stub) => stub.verify(password, null)),
    ).toBe(false);
  });
});
