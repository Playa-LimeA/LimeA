import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertDomainScopeSupported, blockedAccessTargets } from './command-authorization.ts';

test('出卡目标：读取不存在的文件不出卡，创建按最近父目录，只读授权可升级为写', async () => {
  const area = await realpath(await mkdtemp(join(tmpdir(), 'limea-targets-')));
  try {
    const root = join(area, 'workspace');
    const outside = join(area, 'export');
    const readOnly = join(area, 'readonly');
    const system = join(area, 'system');
    for (const dir of [root, outside, readOnly, system]) await mkdir(dir);
    await writeFile(join(readOnly, 'a.txt'), 'a');
    await writeFile(join(outside, 'exists.txt'), 'e');
    const targets = await blockedAccessTargets(
      [
        { path: join(outside, 'missing.txt'), mode: 'read', evidence: '' },
        { path: join(outside, 'new', 'deep.txt'), mode: 'write', evidence: '' },
        { path: join(readOnly, 'a.txt'), mode: 'write', evidence: '' },
        { path: join(readOnly, 'a.txt'), mode: 'read', evidence: '' },
        { path: join(system, 'lib.so'), mode: 'read', evidence: '' },
        { path: join(root, 'in.txt'), mode: 'write', evidence: '' },
      ],
      {
        root,
        scopes: [{ path: readOnly, kind: 'directory', accessMode: 'read' }],
        readRoots: [system],
      },
    );
    assert.deepEqual(
      targets.map((t) => `${t.mode}:${t.path}`),
      [`write:${outside}`, `write:${readOnly}`],
    );
    // 宿主上存在、未授权的读取仍出读卡。
    assert.deepEqual(
      (
        await blockedAccessTargets(
          [{ path: join(outside, 'exists.txt'), mode: 'read', evidence: '' }],
          {
            root,
            scopes: [],
          },
        )
      ).map((t) => `${t.mode}:${t.path}`),
      [`read:${outside}`],
    );
  } finally {
    await rm(area, { recursive: true, force: true });
  }
});

test('Linux 受限档位声明域名时在授权前报错，其他平台与完全访问不受影响', () => {
  const access = { domains: ['example.test'] };
  assert.throws(() => assertDomainScopeSupported(access, false, 'linux'), {
    code: 'DOMAIN_SCOPE_UNSUPPORTED',
  });
  assert.doesNotThrow(() => assertDomainScopeSupported(access, true, 'linux'));
  assert.doesNotThrow(() => assertDomainScopeSupported(access, false, 'win32'));
  assert.doesNotThrow(() => assertDomainScopeSupported({ directories: [] }, false, 'linux'));
});
