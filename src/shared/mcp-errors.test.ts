import test from 'node:test';
import assert from 'node:assert/strict';
import { createInstance } from 'i18next';
import { mcpErrorCode, mcpErrorKey } from './mcp-errors.ts';
import { parseMcpImport } from './mcp-import.ts';
import { McpError, mcpRequestSchema } from './contracts/mcp.ts';
import { mcpZh, mcpEn } from './i18n/locales/mcp.ts';

test('MCP import errors identify invalid JSON, URL, headers and size without exposing input', () => {
  const failures: [string, string][] = [
    ['{"Authorization":"fixture-secret"', 'mcp-invalid-json'],
    [' '.repeat(65537), 'mcp-import-too-large'],
    ...[
      { url: 12 },
      { url: 'https://example.com/' + 'a'.repeat(2049) },
      { url: 'https://user:fixture-secret@example.com' },
      { url: 'https://example.com/?token=fixture-secret' },
    ].map((entry): [string, string] => [JSON.stringify({ test: entry }), 'mcp-invalid-url']),
    ...[
      { Authorization: 12 },
      { Authorization: 'fixture-secret\r\ninvalid' },
      { Host: 'example.com' },
    ].map((headers): [string, string] => [
      JSON.stringify({ test: { url: 'https://example.com', headers } }),
      'mcp-invalid-header',
    ]),
    [
      JSON.stringify({
        test: { url: 'https://example.com', headers: { A: 'a'.repeat(8192), B: 'b'.repeat(8192) } },
      }),
      'mcp-headers-too-large',
    ],
  ];
  for (const [input, expected] of failures) {
    assert.throws(
      () => parseMcpImport(input),
      (error: unknown) => {
        assert.equal(mcpErrorCode(error), expected);
        assert.notEqual(mcpErrorKey(expected), mcpErrorKey('unknown'));
        return true;
      },
    );
  }
});

test('MCP desktop errors keep known codes and redact arbitrary exception messages', () => {
  for (const error of [
    Error('fixture-secret'),
    Object.assign(Error('fixture-secret'), { code: 'mcp-fixture-secret' }),
    Object.assign(Error('fixture-secret'), { code: 'SQLITE_ERROR' }),
    { code: 'mcp-invalid-url', message: 'fixture-secret' },
  ])
    assert.equal(mcpErrorCode(error), 'mcp-operation-failed');
  assert.equal(mcpErrorCode(new McpError('mcp-redirect-denied')), 'mcp-redirect-denied');
  assert.equal(mcpErrorCode(Error('mcp-vault-unavailable')), 'mcp-vault-unavailable');
  const invalid = mcpRequestSchema.safeParse({
    action: 'save',
    serverId: 'a1c84192-2db6-45d5-a93d-7d12de6a5bfa',
    expectedRevision: 0,
    name: 'test',
    url: 12,
    credentials: 'replace',
    headers: {},
  });
  assert.equal(invalid.success, false);
  if (!invalid.success) assert.equal(mcpErrorCode(invalid.error), 'mcp-invalid-url');
});

test('MCP translation keys follow language changes and preserve interpolation', async () => {
  const i18n = createInstance();
  await i18n.init({
    lng: 'zh-CN',
    fallbackLng: 'zh-CN',
    defaultNS: 'shell',
    resources: { 'zh-CN': { shell: { mcp: mcpZh } }, 'en-US': { shell: { mcp: mcpEn } } },
  });
  assert.equal(i18n.t('mcp.addService'), '添加服务');
  assert.equal(i18n.t(mcpErrorKey('mcp-redirect-denied')), mcpZh.errors.redirectDenied);
  await i18n.changeLanguage('en-US');
  assert.equal(i18n.t('mcp.addService'), 'Add service');
  assert.equal(i18n.t(mcpErrorKey('mcp-redirect-denied')), mcpEn.errors.redirectDenied);
  assert.equal(
    i18n.t('mcp.operationFailed', { message: i18n.t(mcpErrorKey('mcp-invalid-json')) }),
    `Operation failed: ${mcpEn.errors.invalidJson}`,
  );
  assert.equal(i18n.t(mcpErrorKey('fixture-secret')), mcpEn.errors.operationFailed);
});
