import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { readFileSync } from 'node:fs';
import {
  FILE_CHANGE_DIFF_MAX_BYTES as maxBytes,
  FILE_CHANGE_DIFF_MAX_LINES as maxLines,
} from '../src/shared/contracts/file-change-diff.ts';

// Time the comparison and result transfer, excluding shared UI/JSON rendering,
// database reads, file writes and the fixture construction itself.
const lines = Array.from(
  { length: 2000 },
  (_, i) => '  const value' + i + ' = getValue(' + i + ');\n',
);
const before = lines.join('');
const change = (n) =>
  lines.map((line, i) => (i % n ? line : line.replace('getValue', 'newValue'))).join('');
const small = lines.slice(0, 40).join('');
const source = readFileSync('src/infrastructure/database/file-changes.ts', 'utf8');
const samples = [
  ['small / one', small, small.replace('getValue', 'newValue')],
  ['repo / one', source, source.replace('treeSource', 'snapshotSource')],
  ['2000 / one', before, change(2000)],
  ['2000 / 10%', before, change(10)],
  ['2000 / 50%', before, change(2)],
  ['2000 / indent', before, lines.map((line) => '  ' + line).join('')],
  ['new file', '', before],
];

function legacy(structuredPatch, kind, a, b, timeout) {
  const patch = structuredPatch('', '', a, b, undefined, undefined, {
    context: kind === 'card' ? 0 : 3,
    stripTrailingCr: true,
    timeout,
  });
  if (!patch) return null;
  let added = 0,
    removed = 0;
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++;
      if (line.startsWith('-')) removed++;
    }
  }
  // Match the amount of text that crosses the native boundary.
  const hunks = [];
  let remaining = kind === 'preview' ? 120 : maxLines;
  let bytes = kind === 'preview' ? Infinity : maxBytes;
  let truncated = false;
  if (kind !== 'card') {
    for (const hunk of patch.hunks) {
      const lines = [];
      for (const line of hunk.lines) {
        if (remaining-- === 0 || (bytes -= Buffer.byteLength(line)) < 0) {
          truncated = true;
          break;
        }
        lines.push(line);
      }
      if (lines.length) hunks.push({ ...hunk, lines });
      if (truncated) break;
    }
  }
  return { added, removed, hunks, truncated };
}

function native(engine, kind, a, b, timeout) {
  if (kind === 'preview') return engine.fileDiffPreview(a, b, 120, timeout);
  return engine.fileDiff(
    a,
    b,
    kind === 'card' ? null : { maxBytes, maxLines, ignoreWhitespace: false },
    timeout,
  );
}

async function measure(fn) {
  const start = performance.now();
  const result = await fn();
  return { ms: performance.now() - start, result };
}
const coldJs = await measure(async () =>
  legacy((await import('diff')).structuredPatch, 'view', before, samples[2][2], 500),
);
const coldRust = await measure(async () =>
  native(await import('../src/native/file-diff.ts'), 'view', before, samples[2][2], 500),
);
assert.ok(coldJs.result);
assert.deepEqual(coldRust.result, coldJs.result);
const { structuredPatch } = await import('diff');
const engine = await import('../src/native/file-diff.ts');

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
const rows = [];
async function benchmark([name, a, b], kind, budget, count) {
  const timings = [[], []];
  const failures = [0, 0];
  const runs = [
    () => legacy(structuredPatch, kind, a, b, budget),
    () => native(engine, kind, a, b, budget),
  ];
  // Two unmeasured iterations, then alternate the execution order.
  for (let i = -2; i < count; i++) {
    const pair = [];
    for (const index of i % 2 ? [1, 0] : [0, 1]) {
      const { ms, result } = await measure(runs[index]);
      pair[index] = result;
      if (i >= 0) {
        timings[index].push(ms);
        if (!result) failures[index]++;
      }
    }
    assert.ok(pair[1], name + ': native comparison failed');
    if (pair[0]) assert.deepEqual(pair[1], pair[0]);
    if (budget > 500) assert.ok(pair[0], name + ': reference comparison failed');
  }
  const [js, rust] = timings.map(median);
  rows.push({
    sample: name,
    kind,
    budget,
    count,
    jsMs: +js.toFixed(4),
    rustMs: +rust.toFixed(4),
    jsTimeouts: failures[0],
    rustFailures: failures[1],
    speedup: failures.some(Boolean) ? null : +(js / rust).toFixed(2),
  });
}

for (const sample of samples) {
  for (const kind of ['view', 'card', 'preview']) {
    await benchmark(sample, kind, kind === 'preview' ? 200 : 500, 11);
  }
}
// Compare completed calculations separately, with the same relaxed deadline on both sides.
for (const sample of samples.slice(4, 6)) await benchmark(sample, 'view', 10000, 5);
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: cpus()[0].model,
      bytes: Buffer.byteLength(before),
      firstViewIncludingImportMs: { js: coldJs.ms, rust: coldRust.ms },
      medians: rows,
    },
    null,
    2,
  ),
);
