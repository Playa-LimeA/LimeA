/* global window, document, MutationObserver, requestAnimationFrame */
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir, cpus, totalmem, release } from 'node:os';
import { resolve, join, relative, isAbsolute } from 'node:path';

// Run after pnpm build. Isolated data only; no user workspace is inspected or changed.
const profile = await mkdtemp(join(tmpdir(), 'limea-files-perf-'));
const env = {
  ...process.env,
  LIMEA_USER_DATA_DIR: profile,
  LIMEA_SKIP_FIRST_LAUNCH: '1',
  LIMEA_DISABLE_SANDBOX_SETUP: '1',
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;
let application;
let page;
let root;
const report = {
  date: new Date().toISOString(),
  cpu: cpus()[0].model,
  logicalCpus: cpus().length,
  memory: totalmem(),
  platform: process.platform,
  osRelease: release(),
  storage: process.env.LIMEA_FILE_PERF_STORAGE ?? 'not reported',
  hostNode: process.version,
  protocol:
    'Production build; 10 fresh processes after shell/backend ready + 30 fresh views in one process; OS file cache NOT cleared. Click-to-first-row double RAF, no profiler. No cold-disk claim.',
};
const stats = (samples) => {
  const ordered = [...samples].sort((a, b) => a - b);
  return {
    count: ordered.length,
    p50: ordered[Math.ceil(ordered.length * 0.5) - 1],
    p95: ordered[Math.ceil(ordered.length * 0.95) - 1],
    max: ordered.at(-1),
  };
};
async function launch() {
  application = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [resolve('.'), '--enable-precise-memory-info'],
    env,
  });
  page = await application.firstWindow();
  await page.waitForFunction(
    async () => (await window.limea.getStartupState()).phase === 'shell-ready',
  );
  await page.evaluate(() => window.limea.getSkills());
  root = await page.evaluate(
    async () => (await window.limea.getWorkspaces()).defaultWorkspace.root,
  );
  const difference = relative(profile, root);
  assert.ok(!isAbsolute(difference) && difference !== '..' && !difference.startsWith('..'));
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1700, 1000),
  );
  await page.evaluate(() => {
    window.fileProbeTasks = [];
    new PerformanceObserver((list) =>
      window.fileProbeTasks.push(
        ...list.getEntries().map((entry) => ({ start: entry.startTime, duration: entry.duration })),
      ),
    ).observe({ entryTypes: ['longtask'] });
  });
}
async function seed(count, base, prefix = 'file-') {
  await mkdir(base, { recursive: true });
  for (let start = 0; start < count; start += 128)
    await Promise.all(
      Array.from({ length: Math.min(128, count - start) }, (_, offset) =>
        writeFile(join(base, `${prefix}${String(start + offset).padStart(5, '0')}.txt`), ''),
      ),
    );
}
async function opening() {
  await page.evaluate(() => {
    window.fileProbeTasks = [];
    window.fileProbePaint = 0;
    window.fileProbeClick = 0;
    let pending = false;
    const observer = new MutationObserver(() => {
      if (pending || !document.querySelector('.file-tree-row')?.getBoundingClientRect().height)
        return;
      pending = true;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          window.fileProbePaint = performance.now();
          observer.disconnect();
        }),
      );
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.querySelector('.details-launcher-entry').addEventListener(
      'click',
      () => {
        window.fileProbeClick = performance.now();
      },
      { once: true },
    );
  });
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await page.waitForFunction(() => window.fileProbePaint > 0);
  return page.evaluate(() => ({
    ms: window.fileProbePaint - window.fileProbeClick,
    longTasks: window.fileProbeTasks.filter((entry) => entry.start >= window.fileProbeClick),
  }));
}
async function closeView() {
  await page.getByRole('button', { name: '返回工作台', exact: true }).click();
}
try {
  const cold = [];
  for (let i = 0; i < 10; i++) {
    await launch();
    if (i === 0) await seed(1000, root);
    cold.push(await opening());
    await closeView();
    await application.close();
    application = undefined;
  }
  report.processCold = { ...stats(cold.map((sample) => sample.ms)), samples: cold };
  console.log(JSON.stringify({ processCold: report.processCold }));
  await launch();
  report.electron = await application.evaluate(() => process.versions);
  const warm = [];
  for (let i = 0; i < 30; i++) {
    warm.push(await opening());
    await closeView();
  }
  report.warm = { ...stats(warm.map((sample) => sample.ms)), samples: warm };
  const index = join(root, 'index');
  await mkdir(index, { recursive: true });
  await seed(19_999, root); // 19,999 files + index = exactly 20,000 root entries.
  await page.requestGC();
  const baseline = await page.evaluate(() => performance.memory.usedJSHeapSize);
  const large = [];
  for (let i = 0; i < 30; i++) {
    large.push(await opening());
    if (i < 29) await closeView();
  }
  const tree = page.getByRole('tree', { name: '文件', exact: true });
  const mounted = await page.locator('.file-tree-row').count();
  assert.ok(mounted < 150);
  const height = await tree.evaluate((element) => element.scrollHeight);
  await tree.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.locator('[data-key="file-19998.txt"]').waitFor();
  const frames = await tree.evaluate(
    (element) =>
      new Promise((resolveFrames) => {
        const samples = [];
        let previous = performance.now();
        let count = 0;
        const frame = (now) => {
          samples.push(now - previous);
          previous = now;
          element.scrollTop = (element.scrollHeight - element.clientHeight) * (count / 180);
          if (++count <= 180) requestAnimationFrame(frame);
          else resolveFrames(samples);
        };
        requestAnimationFrame(frame);
      }),
  );
  await page.requestGC();
  const heap = await page.evaluate(() => performance.memory.usedJSHeapSize);
  report.large = {
    ...stats(large.map((sample) => sample.ms)),
    samples: large,
    mounted,
    scrollHeight: height,
    lastItemReached: true,
    retainedHeapDelta: heap - baseline,
    scrollFrames: stats(frames),
  };
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/file-browser-20k.png' });
  console.log(JSON.stringify({ warm: report.warm, large: report.large }));
  for (let directory = 0; directory < 100; directory++)
    await seed(1000, join(index, `dir-${directory}`), `needle-${directory}-`);
  const searchContext = await page.evaluate(async () => {
    const opened = await window.limea.files.request({
      type: 'openView',
      workspaceId: (await window.limea.getWorkspaces()).defaultWorkspace.workspaceId,
      generation: 100,
      requestId: crypto.randomUUID(),
    });
    const context = { backendEpoch: opened.backendEpoch, viewId: opened.viewId, generation: 100 };
    await window.limea.files.request({
      ...context,
      type: 'ackSnapshot',
      requestId: crypto.randomUUID(),
      initialSnapshotId: opened.initialSnapshotId,
      initialSequence: 0,
    });
    return context;
  });
  const search = await page.evaluate(async (context) => {
    const samples = [];
    let start = performance.now();
    const result = await window.limea.files.request({
      ...context,
      type: 'searchFiles',
      requestId: crypto.randomUUID(),
      query: 'needle-99-00999',
    });
    const cold = performance.now() - start;
    for (let i = 0; i < 30; i++) {
      start = performance.now();
      await window.limea.files.request({
        ...context,
        type: 'searchFiles',
        requestId: crypto.randomUUID(),
        query: `needle-${i}-00999`,
      });
      samples.push(performance.now() - start);
    }
    await window.limea.files.request({
      ...context,
      type: 'disposeView',
      requestId: crypto.randomUUID(),
    });
    return { cold, result, samples };
  }, searchContext);
  assert.equal(search.result.kind, 'complete');
  assert.deepEqual(search.result.results, ['index/dir-99/needle-99-00999.txt']);
  report.search = {
    files: 119999,
    coldMs: search.cold,
    cached: stats(search.samples),
    samples: search.samples,
    measurement: 'Bridge API completion; excludes 200ms UI input coalescing and result paint',
  };
  await page.requestGC();
  const beforeVisit = await page.evaluate(() => performance.memory.usedJSHeapSize);
  for (let i = 0; i < 30; i++) {
    const path = `index/dir-${i}/needle-${i}-00999.txt`;
    await page.getByRole('textbox', { name: '搜索文件', exact: true }).fill(`needle-${i}-00999`);
    await page.locator('.file-search-result').filter({ hasText: path }).click();
    const row = page.locator(`[data-key="${path}"]`);
    await row.waitFor();
    await row.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
  }
  await page.requestGC();
  report.branchTraversal = {
    branches: 30,
    entriesPerBranch: 1000,
    retainedHeapDelta: (await page.evaluate(() => performance.memory.usedJSHeapSize)) - beforeVisit,
    mounted: await page.locator('.file-tree-row').count(),
    note: 'Visit then collapse 30 disjoint branches; includes loaded directory cache, bounds historical tree instances',
  };
  assert.ok(report.branchTraversal.retainedHeapDelta < 128 * 1024 * 1024);
  assert.ok(report.branchTraversal.mounted < 150);
  await writeFile('artifacts/file-browser-performance.json', JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({ search: report.search, report: 'artifacts/file-browser-performance.json' }),
  );
} finally {
  await application?.close();
  const difference = relative(tmpdir(), profile);
  assert.ok(!isAbsolute(difference) && !difference.startsWith('..'));
  await rm(profile, { recursive: true, force: true });
}
