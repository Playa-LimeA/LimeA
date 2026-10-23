import assert from 'node:assert/strict';
import test from 'node:test';
import { isSensitivePath, sensitiveKind } from './sensitive-path.ts';

test('.env 的各种变体都算敏感', () => {
  for (const path of ['.env', '.env.local', '.env.production', 'apps/web/.env'])
    assert.equal(isSensitivePath(path), true, path);
});

test('模板文件不算敏感', () => {
  for (const path of ['.env.example', '.env.sample', '.env.template', '.env.dist'])
    assert.equal(isSensitivePath(path), false, path);
});

test('密钥与证书后缀算敏感', () => {
  for (const path of ['cert.pem', 'server.KEY', 'secrets/server.key', 'keystore.p12', 'id.pfx'])
    assert.equal(isSensitivePath(path), true, path);
});

test('私钥文件名算敏感，公钥不算', () => {
  assert.equal(isSensitivePath('id_rsa'), true);
  assert.equal(isSensitivePath('~/.ssh/id_ed25519'), true);
  assert.equal(isSensitivePath('id_rsa.pub'), false);
});

test('credentials 开头的文件算敏感', () => {
  assert.equal(isSensitivePath('credentials'), true);
  assert.equal(isSensitivePath('config/credentials.json'), true);
});

test('普通代码文件不误报', () => {
  for (const path of ['src/main/git/git-actions.ts', 'README.md', 'keyboard.ts', '.envrc.example'])
    assert.equal(isSensitivePath(path), false, path);
});

test('两档：密钥类算 secret，共享配置算 config', () => {
  assert.equal(sensitiveKind('.env'), 'secret');
  assert.equal(sensitiveKind('certs/server.pem'), 'secret');
  assert.equal(sensitiveKind('id_rsa'), 'secret');
  assert.equal(sensitiveKind('.npmrc'), 'config');
  assert.equal(sensitiveKind('.netrc'), 'config');
  assert.equal(sensitiveKind('.pypirc'), 'config');
});

test('补充模式：secrets 清单、.pgpass、.p8', () => {
  for (const path of ['secrets.json', 'config/.pgpass', 'service-account.p8', 'app.secrets'])
    assert.equal(sensitiveKind(path), 'secret', path);
});
