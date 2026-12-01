import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { valid } from 'semver';
import { z } from 'zod';
import {
  BoundedResponseError,
  readBoundedResponse,
} from '../../infrastructure/web/bounded-response.ts';

export type UpdateSource = 'github' | 'gitcode';

const maxManifestBytes = 96 * 1024;
const maxPayloadBytes = 64 * 1024;
const maxNotesBytes = 12 * 1024;
const manifestTimeoutMs = 15_000;
const maxRedirects = 3;
const repositoryPattern = /^[a-z\d][a-z\d._-]{0,99}\/[a-z\d][a-z\d._-]{0,99}$/i;
const refPattern = /^[a-z\d][a-z\d._-]{0,99}$/i;
const installerNamePattern = /^[a-z\d][a-z\d ._-]{0,140}\.exe$/i;
const stableVersionPattern = /^\d+\.\d+\.\d+$/;
const releaseDatePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const sourceHosts = { github: 'github.com', gitcode: 'gitcode.com' } as const;
const githubAssetHosts = new Set([
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

const trustSchema = z.strictObject({
  publicKey: z.string().min(1).max(512),
  githubRepository: z.string().regex(repositoryPattern),
  gitcodeRepository: z.string().regex(repositoryPattern),
  gitcodeRef: z
    .string()
    .regex(refPattern)
    .refine((ref) => !ref.includes('..') && !ref.endsWith('.')),
});

const envelopeSchema = z.strictObject({ payload: z.string(), signature: z.string() });
const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  source: z.enum(['github', 'gitcode']),
  channel: z.literal('stable'),
  version: z.string().refine(isStableVersion),
  platform: z.literal('win32'),
  arch: z.literal('x64'),
  artifactUrl: z.string().max(1024),
  size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  sha512: z.string().length(88),
  releaseDate: z.string().refine(isReleaseDate),
  notes: z
    .string()
    .max(maxNotesBytes)
    .refine((notes) => Buffer.byteLength(notes) <= maxNotesBytes),
});

export type UpdateManifest = Readonly<z.infer<typeof manifestSchema>>;

export interface UpdateTrust {
  readonly publicKey: KeyObject;
  readonly githubRepository: string;
  readonly gitcodeRepository: string;
  readonly gitcodeRef: string;
}

export class UpdateManifestError extends Error {
  readonly code: 'invalid-manifest' | 'manifest-unavailable';

  constructor(code: 'invalid-manifest' | 'manifest-unavailable', cause?: unknown) {
    super(code === 'invalid-manifest' ? '更新清单验证失败' : '无法读取更新清单', { cause });
    this.name = 'UpdateManifestError';
    this.code = code;
  }
}

function isStableVersion(version: string): boolean {
  return stableVersionPattern.test(version) && valid(version) === version;
}

function isReleaseDate(value: string): boolean {
  if (!releaseDatePattern.test(value)) return false;
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return false;
  const canonical = new Date(date).toISOString();
  return value === canonical || value === canonical.replace('.000Z', 'Z');
}

function decodeBase64(value: string, maxBytes: number): Buffer {
  if (value.length > 4 * Math.ceil(maxBytes / 3)) throw new Error('编码超过大小上限');
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length > maxBytes || bytes.toString('base64') !== value) {
    throw new Error('无效的 Base64 编码');
  }
  return bytes;
}

function sourceRepository(trust: UpdateTrust, source: UpdateSource): string {
  return source === 'github' ? trust.githubRepository : trust.gitcodeRepository;
}

export function parseUpdateTrust(value: unknown): UpdateTrust {
  const { publicKey: encoded, ...sources } = trustSchema.parse(value);
  const normalized = encoded.trim();
  const publicKey = normalized.startsWith('-----BEGIN PUBLIC KEY-----')
    ? createPublicKey(normalized)
    : createPublicKey({ key: decodeBase64(normalized, 128), format: 'der', type: 'spki' });
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('需要 Ed25519 更新公钥');
  return Object.freeze({ publicKey, ...sources });
}

export function getUpdateManifestUrl(trust: UpdateTrust, source: UpdateSource): URL {
  if (source === 'github') {
    return new URL(
      `https://github.com/${trust.githubRepository}/releases/latest/download/update.json`,
    );
  }
  return new URL(
    `https://raw.gitcode.com/${trust.gitcodeRepository}/raw/${trust.gitcodeRef}/update.json`,
  );
}

export function getUpdateReleasePageUrl(
  trust: UpdateTrust,
  source: UpdateSource,
  version?: string,
): URL {
  const tag = version && isStableVersion(version) ? `/tag/v${version}` : '';
  return new URL(
    `https://${sourceHosts[source]}/${sourceRepository(trust, source)}/releases${tag}`,
  );
}

export function getUpdateArtifactUrl(
  trust: UpdateTrust,
  source: UpdateSource,
  version: string,
  installerName: string,
): URL {
  if (!isStableVersion(version) || !installerNamePattern.test(installerName)) {
    throw new Error('更新安装包版本或文件名不符合要求');
  }
  return new URL(
    `https://${sourceHosts[source]}/${sourceRepository(trust, source)}/releases/download/v${version}/${encodeURIComponent(installerName)}`,
  );
}

export function parseSignedUpdateManifest(
  bytes: Uint8Array,
  trust: UpdateTrust,
  source: UpdateSource,
): UpdateManifest {
  try {
    if (bytes.byteLength > maxManifestBytes) throw new Error('更新清单超过大小上限');
    const envelope = envelopeSchema.parse(JSON.parse(utf8Decoder.decode(bytes)));
    const payload = decodeBase64(envelope.payload, maxPayloadBytes);
    const signature = decodeBase64(envelope.signature, 64);
    if (signature.length !== 64 || !verify(null, payload, trust.publicKey, signature)) {
      throw new Error('清单签名不匹配');
    }
    const update = manifestSchema.parse(JSON.parse(utf8Decoder.decode(payload)));
    if (update.source !== source) throw new Error('清单来源不匹配');
    if (decodeBase64(update.sha512, 64).length !== 64) throw new Error('安装包摘要无效');
    const installerName = decodeURIComponent(
      update.artifactUrl.slice(update.artifactUrl.lastIndexOf('/') + 1),
    );
    if (
      getUpdateArtifactUrl(trust, source, update.version, installerName).href !== update.artifactUrl
    ) {
      throw new Error('安装包地址不匹配');
    }
    return Object.freeze(update);
  } catch (error) {
    throw new UpdateManifestError('invalid-manifest', error);
  }
}

function isAllowedManifestRedirect(url: URL, trust: UpdateTrust, source: UpdateSource): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
    return false;
  if (source === 'gitcode') return url.href === getUpdateManifestUrl(trust, source).href;
  if (githubAssetHosts.has(url.hostname)) return true;
  if (url.hostname !== sourceHosts.github || url.search) return false;
  const prefix = `/${trust.githubRepository}/releases/download/v`;
  const suffix = '/update.json';
  return (
    url.pathname.startsWith(prefix) &&
    url.pathname.endsWith(suffix) &&
    isStableVersion(url.pathname.slice(prefix.length, -suffix.length))
  );
}

export async function fetchUpdateManifest(
  trust: UpdateTrust,
  source: UpdateSource,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<UpdateManifest> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(manifestTimeoutMs)]);
  let url = getUpdateManifestUrl(trust, source);
  try {
    for (let redirects = 0; redirects <= maxRedirects; redirects++) {
      requestSignal.throwIfAborted();
      const response = await fetcher(url, { redirect: 'manual', signal: requestSignal });
      if (redirectStatuses.has(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!location || redirects === maxRedirects) throw new Error('更新清单重定向无效');
        url = new URL(location, url);
        if (!isAllowedManifestRedirect(url, trust, source))
          throw new Error('更新清单重定向来源无效');
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`更新清单响应 ${response.status}`);
      }
      const bytes = await readBoundedResponse(response, maxManifestBytes, '更新清单');
      requestSignal.throwIfAborted();
      return parseSignedUpdateManifest(bytes, trust, source);
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof UpdateManifestError) throw error;
    if (error instanceof BoundedResponseError)
      throw new UpdateManifestError('invalid-manifest', error);
    throw new UpdateManifestError('manifest-unavailable', error);
  }
  throw new UpdateManifestError('manifest-unavailable');
}
