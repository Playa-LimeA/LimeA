import assert from 'node:assert/strict';
import test from 'node:test';
import { structuredPatch } from 'diff';
import { fileDiff, fileDiffPreview } from './file-diff.ts';
import {
  FILE_CHANGE_DIFF_MAX_BYTES as maxBytes,
  FILE_CHANGE_DIFF_MAX_LINES as maxLines,
} from '../shared/contracts/file-change-diff.ts';

const view = { maxLines, maxBytes, ignoreWhitespace: false };

function compare(before: string, after: string, ignoreWhitespace: boolean) {
  const expected = structuredPatch('', '', before, after, undefined, undefined, {
    context: 3,
    stripTrailingCr: true,
    ...(ignoreWhitespace
      ? {
          comparator: (a: string, b: string) => a.replace(/[ \t]/g, '') === b.replace(/[ \t]/g, ''),
        }
      : {}),
  });
  const lines = expected.hunks.flatMap((hunk) => hunk.lines);
  const counts = {
    added: lines.filter((line) => line.startsWith('+')).length,
    removed: lines.filter((line) => line.startsWith('-')).length,
  };
  assert.deepEqual(
    fileDiff(before, after, { ...view, ignoreWhitespace }),
    { ...counts, hunks: expected.hunks, truncated: false },
    JSON.stringify({ before, after, ignoreWhitespace }),
  );
  if (!ignoreWhitespace) {
    assert.deepEqual(fileDiff(before, after, null), { ...counts, hunks: [], truncated: false });
  }
}

test('原生差异与旧实现逐片段一致，保留末尾换行、上下文、重复行择路和原始空白', () => {
  const cases = [
    ['', ''],
    ['', '\n'],
    ['\r\n', ''],
    ['x\n', 'x'],
    ['\n', '  '],
    ['a\r\nb', 'a\nb'],
    [' x\t\nx\n', 'x\nx\n'],
    ['a\nb\n', 'b\nb\n'],
    ['a\nb\n', 'a\nc\nb\n'],
    ['\ufeff甲\r\n \t乙\n尾', '\ufeff甲\n乙\n尾\n'],
    ['a\r\r\nb\r', 'x\nb\r'],
    ['a\n' + 'b\n'.repeat(6) + 'c', 'x\n' + 'b\n'.repeat(6) + 'y'],
    ['a\n' + 'b\n'.repeat(7) + 'c', 'x\n' + 'b\n'.repeat(7) + 'y'],
  ];
  let seed = 731;
  function pick(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  }
  const values = ['a', 'a ', 'b', '', '\t', '中文', '⭐️', '🙃', 'a\tb'];
  const sample = () =>
    Array.from({ length: pick(35) }, () => values[pick(values.length)] + (pick(2) ? '\r\n' : '\n'))
      .join('')
      .slice(0, pick(2) ? -1 : undefined);
  for (let i = 0; i < 1000; i++) cases.push([sample(), sample()]);
  for (const [before, after] of cases) {
    compare(before, after, false);
    compare(before, after, true);
  }
});

test('超过展示预算仍返回整份统计，不拆分多字节字符和无换行标记', async () => {
  const before = '甲\n'.repeat(2000);
  const after = '乙\n'.repeat(2000);
  const preview = await fileDiffPreview(before, after, 120);
  assert.ok(preview?.truncated);
  assert.equal(preview.hunks[0].lines.length, 120);
  assert.deepEqual([preview.added, preview.removed], [2000, 2000]);
  const patch = fileDiff('甲', '乙', { ...view, maxBytes: 4 });
  assert.ok(patch?.truncated);
  assert.deepEqual(patch.hunks[0].lines, ['-甲']);
  assert.deepEqual([patch.added, patch.removed], [1, 1]);
  const dense = fileDiff('', '\n'.repeat(256 * 1024), view);
  assert.equal(dense?.added, 256 * 1024);
  assert.equal(dense?.hunks[0].lines.length, maxLines);
});

test('预算耗尽返回不可用，下一次调用仍然可用', async () => {
  assert.equal(fileDiff('a', 'b', view, 0), null);
  assert.equal(await fileDiffPreview('a', 'b', 120, 0), null);
  assert.equal(await fileDiffPreview('\n'.repeat(256 * 1024 + 1), '', 120), null);
  assert.deepEqual((await fileDiffPreview('a', 'b', 120))?.hunks, fileDiff('a', 'b', view)?.hunks);
});
