import { build } from 'vite';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';

const require = createRequire(import.meta.url);
const { createPackage } = createRequire(require.resolve('electron-builder'))('@electron/asar');
const temporary = await mkdtemp(join(tmpdir(), 'limea-browser-runtime-'));
const output = resolve('artifacts/browser-runtime');
await mkdir(output, { recursive: true });
try {
  const source = join(temporary, 'source');
  await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      outDir: source,
      emptyOutDir: false,
      minify: false,
      lib: {
        entry: resolve('src/main/browser/browser-host.ts'),
        formats: ['cjs'],
        fileName: () => 'host.cjs',
      },
      rollupOptions: { external: ['electron', 'node:crypto'] },
    },
  });
  await copyFile(resolve('scripts/browser-runtime-probe.cjs'), join(source, 'main.cjs'));
  await writeFile(
    join(source, 'package.json'),
    JSON.stringify({ name: 'limea-browser-runtime-test', version: '1.0.0', main: 'main.cjs' }),
  );
  const archive = join(temporary, 'browser.asar');
  await createPackage(source, archive);
  for (const [label, entry] of [
    ['unpacked', join(source, 'main.cjs')],
    ['asar', join(archive, 'main.cjs')],
  ]) {
    const env = {
      ...process.env,
      LIMEA_BROWSER_PROBE_PROFILE: join(temporary, `profile-${label}`),
      LIMEA_BROWSER_PROBE_OUTPUT: join(output, label),
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const child = spawn(require('electron'), [entry], { env, stdio: 'inherit', windowsHide: true });
    const timer = setTimeout(() => child.kill(), 60000);
    try {
      const code = await new Promise((resolveCode, reject) => {
        child.once('error', reject);
        child.once('exit', resolveCode);
      });
      if (code !== 0) throw new Error(`browser-runtime-${label}-failed:${code}`);
    } finally {
      clearTimeout(timer);
    }
  }
  const result = JSON.parse(await readFile(join(output, 'asar', 'result.json'), 'utf8'));
  console.log(
    `Browser runtime and ASAR passed: ${result.checks.length} checks each. Bundle: ${result.versions.electron}.`,
  );
} finally {
  const boundary = relative(tmpdir(), temporary);
  const cleanup = async () => {
    if (!boundary || boundary.startsWith('..') || isAbsolute(boundary))
      throw new Error('unsafe-probe-cleanup');
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  };
  await cleanup();
}
