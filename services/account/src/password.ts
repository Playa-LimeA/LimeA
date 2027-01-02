import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

// Version the cost parameters along with the stored hash. Never take a work factor from a request.
const format = 'scrypt$16384$8$5';
const options = { N: 16384, r: 8, p: 5 };

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, options, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return [format, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, record: string | null) {
  // Unknown and pre-migration users still pay the same password verification cost.
  const fields = record?.split('$') ?? [];
  const valid = fields.length === 6 && fields.slice(0, 4).join('$') === format;
  const salt = valid ? Buffer.from(fields[4], 'base64url') : randomBytes(16);
  const expected = valid ? Buffer.from(fields[5], 'base64url') : Buffer.alloc(32);
  const actual = await derive(password, salt);
  return expected.length === actual.length && timingSafeEqual(actual, expected) && valid;
}
