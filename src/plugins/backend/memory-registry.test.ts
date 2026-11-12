import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemoryProvider } from '@limea/plugin-api';
import { createMemoryRegistry } from './memory-registry.ts';
import { pluginManifestSchema } from '../../shared/contracts/plugin-manifest.ts';
const manifest = (id: string, suppress = false) =>
  pluginManifestSchema.parse({
    id,
    name: id,
    version: '1.0.0',
    hostVersion: '>=0.1.0',
    entry: 'index.mjs',
    apiVersion: 14,
    memory: { sources: ['profile'], suppress: suppress ? ['profile'] : [] },
  });
const request = {
  stepId: 'step',
  mode: 'work' as const,
  scopes: [{ source: 'profile' as const, key: 'opaque-scope' }],
};
test('v14 memory is explicit, bounded and exclusive per suppressed source; old manifests remain valid', () => {
  const registry = createMemoryRegistry();
  const first = manifest('fixture.first', true);
  registry
    .reserve(first, () => true)!
    .register({ contribute: async () => ({ contributions: [] }) });
  assert.throws(
    () => registry.reserve(manifest('fixture.second', true), () => true),
    /suppress-conflict/,
  );
  registry.remove(first.id);
  assert.ok(registry.reserve(manifest('fixture.second', true), () => true));
  for (const apiVersion of [11, 12, 13]) {
    const legacy = pluginManifestSchema.parse({
      id: 'fixture.old',
      name: 'Old',
      version: '1.0.0',
      hostVersion: '>=0.1.0',
      entry: 'index.mjs',
      apiVersion,
    });
    assert.equal(
      registry.reserve(legacy, () => true),
      undefined,
    );
  }
  assert.equal(
    pluginManifestSchema.safeParse({
      ...first,
      memory: { sources: ['profile'], suppress: ['workspace'] },
    }).success,
    false,
  );
  for (let i = 0; i < 7; i++) registry.reserve(manifest(`fixture.extra${i}`), () => true);
  assert.throws(() => registry.reserve(manifest('fixture.ninth'), () => true), /capacity/);
});
test('empty, oversized, forged source metadata and undeclared scopes cannot suppress built-in memory', async () => {
  for (const response of [
    { contributions: [{ source: 'profile', text: '' }] },
    { contributions: [{ source: 'profile', text: 'a'.repeat(1001) }] },
    { contributions: [{ source: 'profile', text: 'ok', scopeKey: 'forged' }] },
    { contributions: [{ source: 'workspace', text: 'ok' }] },
  ]) {
    const registry = createMemoryRegistry();
    registry
      .reserve(manifest('fixture.invalid', true), () => true)!
      .register({
        contribute: async () => response as Awaited<ReturnType<MemoryProvider['contribute']>>,
      });
    assert.deepEqual(await registry.collect(request, new AbortController().signal), []);
  }
});
test('unloaded or timed-out contributions are discarded and provider receives no host history', async () => {
  const registry = createMemoryRegistry(),
    reply = Promise.withResolvers<{ contributions: { source: 'profile'; text: string }[] }>();
  let seen: unknown;
  registry
    .reserve(manifest('fixture.late', true), () => true)!
    .register({
      contribute: (input) => {
        seen = input;
        return reply.promise;
      },
    });
  const pending = registry.collect(request, new AbortController().signal);
  await Promise.resolve();
  registry.remove('fixture.late');
  reply.resolve({ contributions: [{ source: 'profile', text: 'late' }] });
  assert.deepEqual(await pending, []);
  assert.deepEqual(seen, request);
  registry
    .reserve(manifest('fixture.timeout', true), () => true)!
    .register({ contribute: () => new Promise(() => {}) });
  const start = Date.now();
  assert.deepEqual(await registry.collect(request, new AbortController().signal), []);
  assert.ok(Date.now() - start < 1500);
});
