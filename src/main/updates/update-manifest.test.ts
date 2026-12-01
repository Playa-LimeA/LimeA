import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import {
  fetchUpdateManifest,
  getUpdateArtifactUrl,
  getUpdateManifestUrl,
  getUpdateReleasePageUrl,
  parseSignedUpdateManifest,
  parseUpdateTrust,
  type UpdateManifest,
} from './update-manifest.ts';

const keys = generateKeyPairSync('ed25519');
const trustInput = {
  publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }),
  githubRepository: 'LimeA-Desktop/LimeA-Releases',
  gitcodeRepository: 'LimeA-Desktop/LimeA-Downloads',
  gitcodeRef: 'stable',
};
const trust = parseUpdateTrust(trustInput);
const artifact = Buffer.from('完整安装包');
const manifest: UpdateManifest = {
  schemaVersion: 1,
  source: 'github',
  channel: 'stable',
  version: '0.2.9',
  platform: 'win32',
  arch: 'x64',
  artifactUrl: getUpdateArtifactUrl(trust, 'github', '0.2.9', 'LimeA Setup 0.2.9.exe').href,
  size: artifact.length,
  sha512: createHash('sha512').update(artifact).digest('base64'),
  releaseDate: '2026-12-01T04:45:07.000Z',
  notes: '应用更新。',
};

function signManifest(value: unknown): { payload: string; signature: string } {
  const bytes = Buffer.from(JSON.stringify(value));
  return {
    payload: bytes.toString('base64'),
    signature: sign(null, bytes, keys.privateKey).toString('base64'),
  };
}

function manifestBytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(signManifest(value)));
}

test('verifies the exact signed payload and constructs fixed per-source endpoints', () => {
  assert.deepEqual(parseSignedUpdateManifest(manifestBytes(manifest), trust, 'github'), manifest);
  assert.equal(
    getUpdateManifestUrl(trust, 'gitcode').href,
    'https://raw.gitcode.com/LimeA-Desktop/LimeA-Downloads/raw/stable/update.json',
  );
  assert.equal(
    getUpdateReleasePageUrl(trust, 'github', manifest.version).href,
    'https://github.com/LimeA-Desktop/LimeA-Releases/releases/tag/v0.2.9',
  );
  const mirror = {
    ...manifest,
    source: 'gitcode',
    artifactUrl: getUpdateArtifactUrl(trust, 'gitcode', manifest.version, 'LimeA Setup.exe').href,
  };
  assert.deepEqual(parseSignedUpdateManifest(manifestBytes(mirror), trust, 'gitcode'), mirror);
});

test('rejects an altered payload, a different public key, and missing or malformed signatures', () => {
  const envelope = signManifest(manifest);
  const otherTrust = parseUpdateTrust({
    ...trustInput,
    publicKey: generateKeyPairSync('ed25519')
      .publicKey.export({ type: 'spki', format: 'der' })
      .toString('base64'),
  });
  assert.throws(() => parseSignedUpdateManifest(manifestBytes(manifest), otherTrust, 'github'), {
    code: 'invalid-manifest',
  });
  for (const broken of [
    { ...envelope, payload: signManifest({ ...manifest, size: 1 }).payload },
    { payload: envelope.payload },
    { ...envelope, signature: envelope.signature.slice(0, -1) },
  ]) {
    assert.throws(
      () => parseSignedUpdateManifest(Buffer.from(JSON.stringify(broken)), trust, 'github'),
      {
        code: 'invalid-manifest',
      },
    );
  }
});

test('rejects signed manifests outside the configured release, format, and platform', () => {
  for (const changes of [
    { source: 'gitcode' },
    { arch: 'arm64' },
    { platform: 'darwin' },
    { version: '0.2.9-beta.1' },
    { version: '0.2.10' },
    { releaseDate: '2026-02-30T01:02:03.000Z' },
    { artifactUrl: manifest.artifactUrl.replace('github.com', 'example.test') },
    { artifactUrl: manifest.artifactUrl.replace('LimeA-Releases', 'Untrusted') },
    { artifactUrl: manifest.artifactUrl.replace('releases/download', 'releases/latest/download') },
    { artifactUrl: manifest.artifactUrl.replace('Setup', 'Setup%2Fpatch') },
    { artifactUrl: `${manifest.artifactUrl}?source=unknown` },
    { artifactUrl: manifest.artifactUrl.replace('.exe', '.zip') },
    { artifactUrl: manifest.artifactUrl.replace('Setup', 'Setup%0A') },
    { sha512: 'x'.repeat(88) },
    { size: 0 },
    { notes: '长'.repeat(4300) },
    { unexpected: 'value' },
  ]) {
    assert.throws(
      () => parseSignedUpdateManifest(manifestBytes({ ...manifest, ...changes }), trust, 'github'),
      {
        code: 'invalid-manifest',
      },
    );
  }
});

test('fetch checks every redirect and bounds the response before accepting it', async () => {
  const signal = new AbortController().signal;
  const responses = [
    Response.redirect(
      'https://github.com/LimeA-Desktop/LimeA-Releases/releases/download/v0.2.9/update.json',
    ),
    Response.redirect('https://release-assets.githubusercontent.com/content?download=1'),
    new Response(new Uint8Array(manifestBytes(manifest))),
  ];
  const update = await fetchUpdateManifest(trust, 'github', signal, async (_url, options) => {
    assert.equal(options?.redirect, 'manual');
    return responses.shift()!;
  });
  assert.deepEqual(update, manifest);

  let calls = 0;
  await assert.rejects(
    fetchUpdateManifest(trust, 'github', signal, async () => {
      calls++;
      return Response.redirect('https://example.org/update.json');
    }),
    { code: 'manifest-unavailable' },
  );
  assert.equal(calls, 1);
  await assert.rejects(
    fetchUpdateManifest(
      trust,
      'gitcode',
      signal,
      async () => new Response('x'.repeat(96 * 1024 + 1)),
    ),
    { code: 'invalid-manifest' },
  );
});

test('preserves a caller cancellation before any network request', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    fetchUpdateManifest(trust, 'github', controller.signal, async () => {
      assert.fail('issued an update request after cancellation');
    }),
    { name: 'AbortError' },
  );
});
