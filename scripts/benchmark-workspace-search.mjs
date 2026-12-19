import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createFileSearch } from '../src/infrastructure/filesystem/file-search.ts';
import { createFileNameSearch } from '../src/infrastructure/filesystem/file-name-search.ts';
import { readBrowserDirectory } from '../src/infrastructure/filesystem/file-browser-io.ts';

// Run the four original modules directly, with identical dependencies and Node runtime.
// Keep the benchmark independent of the current index and never rewrite the working tree.
const base = '5d89d72607c65cadba65d0f8e373d7d461de0eb3';
const directory = 'src/infrastructure/filesystem/';
const url = new URL('../' + directory, import.meta.url).href;
async function baseline() {
  const modules = new Map();
  for (const file of ['file-search', 'glob-search', 'file-name-search', 'file-browser-io']) {
    const source = execFileSync('git', ['show', base + ':' + directory + file + '.ts'], {
      encoding: 'utf8',
    });
    modules.set(
      url + file + '.ts?before',
      source.replace("'./glob-search.ts'", "'./glob-search.ts?before'"),
    );
  }
  const hook = registerHooks({
    load(id, context, next) {
      const source = modules.get(id);
      return source === undefined
        ? next(id, context)
        : { source, shortCircuit: true, format: 'module-typescript' };
    },
  });
  try {
    return {
      ...(await import(url + 'file-search.ts?before')),
      ...(await import(url + 'file-name-search.ts?before')),
      ...(await import(url + 'file-browser-io.ts?before')),
    };
  } finally {
    hook.deregister();
  }
}

const old = await baseline();
const current = { createFileSearch, createFileNameSearch, readBrowserDirectory };
const signal = new AbortController().signal;
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const round = (n) => Number(n.toFixed(3));
const rows = [];
async function measure(label, before, after, rounds) {
  const times = [[], []];
  let size;
  for (let i = 0; i <= rounds; i++) {
    const results = [];
    for (const side of i % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      results[side] = await (side ? after : before)();
      times[side].push(performance.now() - start);
    }
    if (results.some((result) => result.truncationReason === 'time-limit')) {
      const [oldVisited, rustVisited] = results.map((result) => result.visitedEntries);
      console.warn({ label, skipped: 'time-limit', oldVisited, rustVisited });
      return;
    }
    assert.deepEqual(results[1], results[0], label);
    const r = results[0];
    if (r.type === 'glob') {
      assert.equal(r.scanComplete, true);
      size = r.visitedEntries + ' / ' + r.matchedFiles;
    } else {
      assert.equal(r.kind, 'complete');
      size = r.totalCount ?? r.results.length;
    }
  }
  const [a, b] = times.map((t) => median(t.slice(1)));
  const row = {
    label,
    size,
    rounds,
    firstOld: round(times[0][0]),
    firstRust: round(times[1][0]),
    oldMs: round(a),
    rustMs: round(b),
    speedup: round(a / b),
    savedPct: round(100 * (1 - b / a)),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}

const temp = await realpath(tmpdir());
const root = await mkdtemp(join(temp, 'limea-search-bench-'));
try {
  console.log({ base, node: process.version, platform: process.platform, cpu: cpus()[0]?.model });
  // Freeze the live source tree, including mtime ties, while other work may be in progress.
  await cp('src', join(root, 'src'), { recursive: true, preserveTimestamps: true });
  const flat = join(root, 'flat');
  await mkdir(flat);
  for (let start = 0; start < 10000; start += 50) {
    await Promise.all(
      Array.from({ length: 50 }, (_, n) =>
        writeFile(join(flat, 'Workspace-' + (start + n) + (n % 10 ? '.ts' : '-文件.md')), ''),
      ),
    );
  }
  const glob = (api, path, pattern) => {
    const search = api.createFileSearch();
    return () => search.glob({ path, pattern }, { workspaceRoot: root, signal });
  };
  for (const [path, pattern, rounds] of [
    ['src', '**/glob-search.ts', 5],
    ['src', '**/*.ts', 5],
    ['src', '**/*.limea-no-such-extension', 5],
    ['flat', '**/*.md', 3],
  ]) {
    await measure(
      path + ' ' + pattern,
      glob(old, path, pattern),
      glob(current, path, pattern),
      rounds,
    );
  }
  const list = (api) => () => api.readBrowserDirectory(root, 'flat', signal);
  await measure('directory 10k', list(old), list(current), 11);

  const query = async (engine, q) => {
    const result = await engine.search('bench', flat, q, undefined, signal);
    // Creation time is wall-clock metadata, not part of matching.
    return { ...result, builtAt: 0 };
  };
  const cold = (api) => async () => {
    const engine = api.createFileNameSearch();
    try {
      return await query(engine, 'workspace');
    } finally {
      await engine.dispose();
    }
  };
  await measure('new index 10k', cold(old), cold(current), 11);
  const a = old.createFileNameSearch(),
    b = current.createFileNameSearch();
  try {
    assert.deepEqual(await query(a, 'workspace'), await query(b, 'workspace'));
    for (const q of ['workspace', '文件', 'Workspace-5678.ts', 'no-such-name']) {
      await measure(
        'cached 10k ' + q,
        () => query(a, q),
        () => query(b, q),
        51,
      );
    }
  } finally {
    await Promise.all([a.dispose(), b.dispose()]);
  }
  console.table(rows);
} finally {
  assert.equal(dirname(await realpath(root)), temp);
  assert.ok(basename(root).startsWith('limea-search-bench-'));
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
