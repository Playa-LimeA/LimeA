import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatFileReferenceHref,
  formatFileReferenceLabel,
  formatFileReferencePath,
  parseFileReference,
  parseRenderedFileReference,
} from './file-reference.ts';

test('文件引用保留相对路径、逻辑行和完整范围，不依赖显示标签', () => {
  assert.deepEqual(parseFileReference('./src/app.ts#L42-L60'), {
    relativePath: 'src/app.ts',
    location: { line: 42, endLine: 60 },
  });
  assert.deepEqual(parseFileReference('package.json'), { relativePath: 'package.json' });
  assert.deepEqual(parseFileReference('SRC/中文.ts#L1'), {
    relativePath: 'SRC/中文.ts',
    location: { line: 1 },
  });
  const reference = parseFileReference('src/app.ts#L42-L60')!;
  assert.equal(formatFileReferenceLabel(reference), 'app.ts:42–60');
  assert.equal(formatFileReferencePath(reference), 'src/app.ts:42–60');
});

test('只解码一次，编码文件名经过内部传递仍保持原义', () => {
  const cases = [
    ['docs/中文%20%28说明%29.md#L3', 'docs/中文 (说明).md'],
    ['src/%252e%252e/literal.ts#L2', 'src/%2e%2e/literal.ts'],
    ['docs/a%23b%3Fc%25d.md', 'docs/a#b?c%d.md'],
  ] as const;
  for (const [href, path] of cases) {
    const reference = parseFileReference(href)!;
    assert.equal(reference.relativePath, path);
    assert.deepEqual(parseRenderedFileReference(formatFileReferenceHref(reference)), reference);
  }
  assert.equal(formatFileReferenceHref(parseFileReference('docs/%28a%29.md')!), '/docs/%28a%29.md');
});

test('拒绝穿越、平台绝对路径和无效位置，不能回退成第一行', () => {
  const rejected = [
    '',
    '.',
    './',
    '#L2',
    '/src/app.ts#L2',
    '//server/share/a',
    'C:/repo/a.ts',
    'C:\\repo\\a.ts',
    '\\\\?\\C:\\repo\\a.ts',
    'src\\app.ts',
    'src/../app.ts',
    'src/%2e%2e/app.ts',
    './src/%2E%2E/%2E%2E/x.ts#L2',
    '%2Fetc/passwd',
    'src/%00a.ts',
    'src/%5Ca.ts',
    'src/%ZZ.ts',
    'src/\ud800.ts',
    'src/a.ts?query',
    'file:///repo/a.ts',
    'javascript:alert(1)',
    'https://example.com/a.ts#L2',
    'src/a.ts:42',
    'src/a.ts#heading',
    'src/a.ts#L0',
    'src/a.ts#L1-L0',
    'src/a.ts#L2-L1',
    'src/a.ts#L1-L2#L3',
    'src/a.ts#L9007199254740992',
    'src/a.ts#L1-L9007199254740992',
    'src/a.ts#L999999999999999999999999999999',
  ];
  for (const href of rejected) assert.equal(parseFileReference(href), null, href);
  assert.equal(parseRenderedFileReference('//src/app.ts#L2'), null);
  assert.equal(parseRenderedFileReference('src/app.ts#L2'), null);
  assert.deepEqual(parseFileReference('src/app.ts#L9007199254740991'), {
    relativePath: 'src/app.ts',
    location: { line: Number.MAX_SAFE_INTEGER },
  });
});
