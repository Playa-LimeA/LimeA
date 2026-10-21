import assert from 'node:assert/strict';
import test from 'node:test';
import { builtinSearchProviders } from '@limea/search-providers';

test('内置来源注册表：标识唯一、内置前缀与 https 默认地址', () => {
  const ids = builtinSearchProviders.map(({ provider }) => provider.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const { provider, endpoint } of builtinSearchProviders) {
    assert.match(provider.id, /^limea\.[a-z0-9-]+$/);
    assert.match(provider.name.trim(), /\S/);
    assert.equal(new URL(endpoint).protocol, 'https:');
  }
});
