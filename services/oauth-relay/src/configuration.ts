import { z } from 'zod';
import { digest, keyring, decode } from './crypto.ts';
import { RelayError } from './protocol.ts';

const settingsSchema = z.object({
  PUBLIC_ORIGIN: z.url(),
  RESULT_KEYRING: z.string().min(1),
  FINGERPRINT_KEY: z.string().min(1),
  GATEWAY_ID: z.string().min(1),
  REGISTRATION_ID: z.string().regex(/^[a-z0-9-]+$/),
  CONFIG_VERSION: z.string().min(1),
  STORAGE_EPOCH: z.string().min(1),
  ACCEPT_CREATED_AFTER: z.string().regex(/^\d{1,15}$/),
  DISPATCH_ENABLED: z.enum(['true', 'false']),
});
export type Settings = z.infer<typeof settingsSchema> & {
  CLIENT_ID: string;
  CLIENT_SECRET: string;
  permissionSet:
    | 'gmail-modify'
    | 'notion-read'
    | 'todoist-read-write'
    | 'dida365-read-write'
    | 'baidu-netdisk-read-write';
};
export function settings(env: unknown, registration?: string): Settings {
  const parsed = settingsSchema.safeParse(env);
  if (!parsed.success) throw new RelayError('configuration_error', 503);
  const result = parsed.data;
  const origin = new URL(result.PUBLIC_ORIGIN);
  if (
    origin.protocol !== 'https:' ||
    origin.origin !== result.PUBLIC_ORIGIN ||
    origin.username ||
    origin.password
  )
    throw new RelayError('configuration_error', 503);
  keyring(result.RESULT_KEYRING);
  try {
    if (decode(result.FINGERPRINT_KEY).length !== 32) throw new Error();
  } catch {
    throw new RelayError('configuration_error', 503);
  }
  const id = registration ?? result.REGISTRATION_ID;
  if (['google', 'todoist', 'dida365', 'baidu-netdisk'].includes(result.REGISTRATION_ID))
    throw new RelayError('configuration_error', 503);
  if (
    !['google', 'todoist', 'dida365', 'baidu-netdisk'].includes(id) &&
    id !== result.REGISTRATION_ID
  )
    throw new RelayError('unknown_registration', 404);
  const google = id === 'google';
  const todoist = id === 'todoist';
  const dida365 = id === 'dida365';
  const baiduNetdisk = id === 'baidu-netdisk';
  const prefix = google
    ? 'GOOGLE'
    : todoist
      ? 'TODOIST'
      : dida365
        ? 'DIDA365'
        : baiduNetdisk
          ? 'BAIDU_NETDISK'
          : 'NOTION';
  const values = env as Record<string, unknown>;
  const client = z
    .string()
    .min(1)
    .max(256)
    .safeParse(values[prefix + '_CLIENT_ID']);
  const secret = z
    .string()
    .min(1)
    .max(2048)
    .safeParse(values[prefix + '_CLIENT_SECRET']);
  if (!client.success || !secret.success) throw new RelayError('configuration_error', 503);
  return {
    ...result,
    REGISTRATION_ID: id,
    CLIENT_ID: client.data,
    CLIENT_SECRET: secret.data,
    permissionSet: google
      ? 'gmail-modify'
      : todoist
        ? 'todoist-read-write'
        : dida365
          ? 'dida365-read-write'
          : baiduNetdisk
            ? 'baidu-netdisk-read-write'
            : 'notion-read',
  };
}
export function requireDispatch(config: Settings) {
  if (config.DISPATCH_ENABLED !== 'true') throw new RelayError('registration_disabled', 503);
}
export function callbackUrl(config: Settings) {
  return `${config.PUBLIC_ORIGIN}/v1/registrations/${config.REGISTRATION_ID}/callback`;
}
export function configStamp(config: Settings) {
  return digest(
    JSON.stringify([
      config.GATEWAY_ID,
      config.REGISTRATION_ID,
      config.PUBLIC_ORIGIN,
      config.CLIENT_ID,
      config.CONFIG_VERSION,
      config.STORAGE_EPOCH,
      config.permissionSet,
    ]),
  );
}
