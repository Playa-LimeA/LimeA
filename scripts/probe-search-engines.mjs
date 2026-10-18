// Candidate packages live in the ignored development cache; production installs only the winner.
// pnpm --dir node_modules/.cache/limea-search-probe add ripgrep@0.3.1 @vscode/ripgrep@1.18.0 --ignore-scripts
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile, mkdtemp, rm, lstat } from 'node:fs/promises';
import { tmpdir, cpus, totalmem } from 'node:os';
import { resolve, join, relative, isAbsolute, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const cache = resolve('node_modules/.cache/limea-search-probe');
const require = createRequire(join(cache, 'package.json'));
const native = (await import(pathToFileURL(require.resolve('@vscode/ripgrep')).href)).rgPath;
const wasm = pathToFileURL(require.resolve('ripgrep')).href;
const wrapperSource = await readFile(require.resolve('ripgrep'), 'utf8');
const sourceAudit = {
  at: new Date().toISOString(),
  package: 'ripgrep@0.3.1',
  sourceSha256: createHash('sha256').update(wrapperSource).digest('hex'),
  automaticallyExpandsPreopens: wrapperSource.includes('resolvedPreopens[absPath] = absPath'),
  accepted: false,
  decision:
    'Use @vscode/ripgrep@1.18.0: the WASM public wrapper expands preopens beyond the approved root, with no public opt-out. Performance cannot override this source-contract gate.',
};
await mkdir('internal-docs', { recursive: true });
await writeFile(
  'internal-docs/search-engine-source-audit.json',
  JSON.stringify(sourceAudit, null, 2),
);
console.log(JSON.stringify(sourceAudit));
// The optional full comparison remains reproducible; do not benchmark a rejected candidate by default.
if (!process.argv.includes('--benchmark')) process.exit(0);
const workerSource = `const {parentPort,workerData}=require('node:worker_threads');
(async()=>{let stdout='',stderr='',truncated=false;try{
const {ripgrep}=await import(workerData.module);
const result=await ripgrep(workerData.args,{nodeWasi:false,env:{},preopens:{'.':workerData.root},stdout:{write(chunk){stdout+=Buffer.from(chunk).toString();if(stdout.length>65536){stdout=stdout.slice(0,65536);truncated=true;throw new Error('probe-output-limit');}}},stderr:{write(chunk){stderr=(stderr+Buffer.from(chunk).toString()).slice(0,4096);}}});
parentPort.postMessage({code:result.code,stdout,stderr,truncated});
}catch(error){parentPort.postMessage({code:truncated?0:2,stdout,stderr,error:String(error),truncated});}finally{parentPort.close();}})();`;
function run(engine, root, args, abortAfter) {
  const started = performance.now();
  return new Promise((resolveResult, reject) => {
    let output = '',
      errors = '',
      result,
      timer,
      killTimer,
      stoppedAt;
    const stop = () => {
      stoppedAt ??= performance.now();
      if (engine === 'wasm') void processHandle.terminate();
      else processHandle.kill();
    };
    const processHandle =
      engine === 'wasm'
        ? new Worker(workerSource, { eval: true, workerData: { module: wasm, root, args } })
        : spawn(native, args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (engine === 'wasm')
      processHandle.on('message', (value) => {
        result = value;
      });
    else {
      processHandle.stdout.on('data', (chunk) => {
        output += chunk.toString();
        if (output.length > 65536) {
          output = output.slice(0, 65536);
          stop();
        }
      });
      processHandle.stderr.on('data', (chunk) => {
        errors = (errors + chunk.toString()).slice(0, 4096);
      });
    }
    const finish = (code) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      const elapsed = performance.now() - started;
      resolveResult({
        ...result,
        ...(engine === 'native'
          ? { stdout: output, stderr: errors, code, truncated: stoppedAt !== undefined }
          : {}),
        elapsed,
        cleanupMs: stoppedAt === undefined ? null : performance.now() - stoppedAt,
      });
    };
    processHandle.once(engine === 'wasm' ? 'exit' : 'close', finish);
    processHandle.once('error', (error) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      reject(error);
    });
    timer = setTimeout(stop, 30_000);
    if (abortAfter !== undefined) killTimer = setTimeout(stop, abortAfter);
  });
}
const base = [
  '--no-config',
  '--hidden',
  '--no-ignore-parent',
  '--no-ignore-global',
  '--no-require-git',
  '--sort',
  'path',
  '--color',
  'never',
  ...['.git', '.svn', '.hg', '.bzr', '.jj', '.sl'].flatMap((dir) => ['--glob', `!**/${dir}/**`]),
];
const sample = await mkdtemp(join(tmpdir(), 'limea-search-benchmark-'));
const generated = join(sample, 'generated');
const reports = [];
const snapshots = [];
try {
  await mkdir(generated);
  await mkdir(join(generated, '.hidden'));
  await mkdir(join(generated, '.git'));
  await writeFile(join(generated, '.gitignore'), 'ignored/\n');
  await mkdir(join(generated, 'ignored'));
  await writeFile(join(generated, 'ignored', 'secret.txt'), 'needle');
  await writeFile(join(generated, '.hidden', '中文.txt'), 'needle\nplain needle\n');
  for (let batch = 0; batch < 100; batch++) {
    const dir = join(generated, `directory-${batch}`);
    await mkdir(dir);
    await Promise.all(
      Array.from({ length: 501 }, (_, i) =>
        writeFile(join(dir, `${i}.txt`), i === 0 ? 'needle 中文\nplain\n' : 'plain\n'),
      ),
    );
  }
  const roots = [];
  for (const [name, source] of [
    ['limea', resolve('.')],
    ['zcode', resolve('E:/ZCode')],
  ]) {
    const target = join(sample, name);
    await mkdir(target);
    const files = execFileSync('git', ['-C', source, 'ls-files', '-z'], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
      .split('\0')
      .filter(Boolean);
    const hashes = [],
      skipped = [];
    for (let offset = 0; offset < files.length; offset += 32)
      await Promise.all(
        files.slice(offset, offset + 32).map(async (path) => {
          const from = join(source, path),
            to = join(target, path);
          const info = await lstat(from);
          if (!info.isFile() || info.size > 16 * 1024 * 1024) {
            skipped.push(path);
            return;
          }
          const data = await readFile(from);
          await mkdir(dirname(to), { recursive: true });
          await writeFile(to, data);
          hashes.push([path, createHash('sha256').update(data).digest('hex')]);
        }),
      );
    hashes.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    snapshots.push({
      name,
      revision: execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim(),
      files: hashes.length,
      sha256: createHash('sha256').update(JSON.stringify(hashes)).digest('hex'),
      skipped,
    });
    roots.push(target);
  }
  roots.push(generated);
  const cases = [
    ['literal', ['--files-with-matches', '-e', 'needle']],
    ['regex', ['--files-with-matches', '-e', 'need[a-z]+']],
    ['no-match', ['--files-with-matches', '-e', 'limea_probe_no_such_51b2']],
    ['count', ['--count', '-e', 'needle']],
    ['content', ['--json', '-e', 'needle']],
    ['high-hit', ['--files-with-matches', '-e', 'plain']],
  ];
  const normalizePath = (value) => value.replaceAll('\\', '/').replace(/^\.\//, '');
  const normalize = (kind, value) =>
    kind === 'content'
      ? value.split('\n').flatMap((line) => {
          try {
            const item = JSON.parse(line);
            return item.type === 'match'
              ? [
                  [
                    normalizePath(item.data.path.text ?? item.data.path.bytes),
                    item.data.line_number,
                    item.data.lines.text?.replaceAll('\r\n', '\n') ?? item.data.lines.bytes,
                  ],
                ]
              : [];
          } catch {
            return [];
          }
        })
      : value.trim().split(/\r?\n/).filter(Boolean).map(normalizePath);
  for (let round = 1; round <= 2; round++)
    for (const root of roots)
      for (const [kind, flags] of cases) {
        const args = [...base, ...flags, '--', '.'];
        const runs = {};
        for (const engine of ['native', 'wasm']) {
          const first = await run(engine, root, args);
          const times = [];
          let latest = first;
          for (let n = 0; n < 20; n++) {
            latest = await run(engine, root, args);
            times.push(latest.elapsed);
          }
          times.sort((a, b) => a - b);
          runs[engine] = {
            firstMs: first.elapsed,
            medianMs: times[10],
            p95Ms: times[18],
            code: latest.code,
            stderr: latest.stderr,
            error: latest.error,
            normalized: normalize(kind, latest.stdout ?? ''),
          };
        }
        const equal =
          JSON.stringify(runs.native.normalized.slice(0, 20)) ===
          JSON.stringify(runs.wasm.normalized.slice(0, 20));
        const medianPass = runs.wasm.medianMs <= Math.max(100, 2 * runs.native.medianMs),
          p95Pass = runs.wasm.p95Ms <= Math.max(5000, 2 * runs.native.p95Ms);
        for (const value of Object.values(runs)) {
          value.returned = value.normalized.length;
          delete value.normalized;
        }
        const row = {
          round,
          sample: root === generated ? 'generated-50100-files' : relative(sample, root),
          kind,
          equal,
          medianPass,
          p95Pass,
          ...runs,
        };
        reports.push(row);
        console.log(JSON.stringify(row));
      }
  const cancelArgs = [...base, '--files-with-matches', '-e', 'plain', '--', '.'];
  const cancellation = {};
  for (const engine of ['wasm', 'native'])
    cancellation[engine] = await run(engine, generated, cancelArgs, 10);
  let revision;
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {}
  const report = {
    at: new Date().toISOString(),
    revision,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model,
    memory: totalmem(),
    packages: { wasm: 'ripgrep@0.3.1', native: '@vscode/ripgrep@1.18.0' },
    snapshots,
    reports,
    cancellation,
  };
  await mkdir('internal-docs', { recursive: true });
  await writeFile('internal-docs/search-engine-probe.json', JSON.stringify(report, null, 2));
} finally {
  const delta = relative(resolve(tmpdir()), resolve(sample));
  assert.ok(
    delta.startsWith('limea-search-benchmark-') && !delta.startsWith('..') && !isAbsolute(delta),
    'Unexpected probe root',
  );
  await rm(sample, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
