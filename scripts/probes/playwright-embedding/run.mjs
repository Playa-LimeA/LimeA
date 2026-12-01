import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, cp, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const source = fileURLToPath(new URL('.', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'limea-pw-assessment-'));
const packaged = process.argv.includes('--asar');
const webview = process.argv.includes('--webview');
const retained = process.argv.includes('--retained-webview');
if (webview && retained) throw new Error('Select one webview probe.');
if (packaged && (webview || retained))
  throw new Error('The webview probes currently support unpacked execution only.');
let entry = join(source, retained ? 'retained-webview.cjs' : webview ? 'webview.cjs' : 'probe.cjs');
if (packaged) {
  const root = await mkdtemp(join(tmpdir(), 'limea-pw-assessment-package-'));
  for (const file of ['probe.cjs', 'transport.cjs']) await cp(join(source, file), join(root, file));
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'limea-pw-assessment', version: '1.0.0', main: 'probe.cjs' }),
  );
  const coreRequire = createRequire(require.resolve('playwright/package.json'));
  const coreRoot = resolve(coreRequire.resolve('playwright-core/package.json'), '..');
  await cp(coreRoot, join(root, 'node_modules/playwright-core'), { recursive: true });
  const { createPackage } = createRequire(require.resolve('electron-builder'))('@electron/asar');
  const archive = resolve('artifacts/playwright-assessment/probe.asar');
  await createPackage(root, archive);
  console.log('ASAR_BYTES', (await stat(archive)).size);
  entry = join(archive, 'probe.cjs');
}
const output = resolve(
  'artifacts/playwright-assessment',
  retained ? 'retained-webview' : webview ? 'webview' : packaged ? 'asar' : 'unpacked',
);
await mkdir(output, { recursive: true });
const env = {
  ...process.env,
  LIMEA_PW_ASSESSMENT_PROFILE: profile,
  LIMEA_PW_ASSESSMENT_OUTPUT: output,
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;
const child = spawn(require('electron'), [entry], { env, stdio: 'inherit', windowsHide: true });
const timer = setTimeout(() => child.kill(), 120000);
const code = await new Promise((resolveCode, reject) => {
  child.once('exit', resolveCode);
  child.once('error', reject);
});
clearTimeout(timer);
console.log(JSON.stringify({ code, output, profile }));
process.exitCode = code ?? 1;
