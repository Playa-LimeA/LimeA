import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createMcpVault } from './credential-vault.ts';
import { parseMcpImport } from '../../shared/mcp-import.ts';

test('credential envelopes bind server, endpoint, version and purpose and never return secrets on errors', () => {
  const vault = createMcpVault({
    available: () => true,
    encrypt: (text) => Buffer.from(text),
    decrypt: (buffer) => buffer.toString(),
  });
  const binding = {
    serverId: randomUUID(),
    endpoint: 'https://example.com/mcp',
    credentialVersion: 1,
    purpose: 'mcp-headers',
  };
  const sealed = vault({ action: 'seal', binding, value: { Authorization: 'secret' } });
  assert.equal(sealed.ok, true);
  if (!sealed.ok) return;
  const opened = vault({ action: 'open', binding, ciphertext: sealed.value });
  assert.deepEqual(opened, { ok: true, value: '{"Authorization":"secret"}' });
  for (const patch of [
    { serverId: randomUUID() },
    { endpoint: 'https://example.com/other' },
    { credentialVersion: 2 },
    { purpose: 'other' },
  ]) {
    const reply = vault({
      action: 'open',
      binding: { ...binding, ...patch },
      ciphertext: sealed.value,
    });
    assert.equal(reply.ok, false);
    assert.ok(!JSON.stringify(reply).includes('secret'));
  }
  assert.equal(vault({ action: 'seal', binding, value: { Host: 'attacker' } }).ok, false);
});
test('Cyrene import accepts HTTP aliases and rejects unsupported, malformed and credential-bearing URLs', () => {
  for (const type of ['http', 'streamable-http', 'streamableHttp'])
    assert.equal(
      parseMcpImport(
        JSON.stringify({
          mcpServers: {
            test: { type, url: 'https://example.com/mcp', headers: { Authorization: 'secret' } },
          },
        }),
      )[0]?.name,
      'test',
    );
  for (const entry of [
    { type: 'sse', url: 'https://example.com' },
    { type: 1, url: 'https://example.com' },
    { transport: 'sse', url: 'https://example.com' },
    { command: '', url: 'https://example.com' },
    { command: 'node' },
    { url: 'http://localhost/mcp' },
    { url: 'https://user:secret@example.com' },
    { url: 'https://example.com?key=secret' },
    { url: 'https://example.com', headers: { Authorization: 1 } },
    null,
  ])
    assert.throws(() => parseMcpImport(JSON.stringify({ test: entry })));
  assert.throws(() => parseMcpImport(JSON.stringify({ mcpServers: {}, ignored: {} })));
});
