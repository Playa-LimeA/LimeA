import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/password.ts';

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
});
