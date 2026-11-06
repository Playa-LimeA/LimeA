import { z } from 'zod';
import { RelayError, type Envelope } from './protocol.ts';

const encoder = new TextEncoder();
export function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
export function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  );
}
export function randomSecret() {
  return encode(crypto.getRandomValues(new Uint8Array(32)));
}
export async function digest(value: string) {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}
export async function equalHash(left: string, right: string) {
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(left)),
    crypto.subtle.digest('SHA-256', encoder.encode(right)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}
const ringSchema = z.object({
  active: z.string().min(1).max(32),
  keys: z.record(z.string(), z.string()),
});
export function keyring(value: string) {
  try {
    const ring = ringSchema.parse(JSON.parse(value));
    if (
      !ring.keys[ring.active] ||
      Object.values(ring.keys).some((key) => decode(key).length !== 32)
    )
      throw new Error();
    return ring;
  } catch {
    throw new RelayError('configuration_error', 503);
  }
}
export async function fingerprint(secret: string, value: unknown) {
  const bytes = decode(secret);
  if (bytes.length !== 32) throw new RelayError('configuration_error', 503);
  const key = await crypto.subtle.importKey(
    'raw',
    bytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return encode(
    new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify(value)))),
  );
}
export async function seal(secret: string, value: unknown, context: string): Promise<Envelope> {
  const ring = keyring(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey(
    'raw',
    decode(ring.keys[ring.active]),
    'AES-GCM',
    false,
    ['encrypt'],
  );
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return { keyId: ring.active, iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)) };
}
export async function unseal<T>(secret: string, envelope: Envelope, context: string): Promise<T> {
  const ring = keyring(secret);
  if (!ring.keys[envelope.keyId]) throw new RelayError('configuration_error', 503);
  const key = await crypto.subtle.importKey(
    'raw',
    decode(ring.keys[envelope.keyId]),
    'AES-GCM',
    false,
    ['decrypt'],
  );
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(envelope.iv), additionalData: encoder.encode(context) },
    key,
    decode(envelope.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(clear)) as T;
}
