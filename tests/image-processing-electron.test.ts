import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createPackageWithOptions } from '@electron/asar';

const require = createRequire(import.meta.url);
const electronPath: string = require('electron');

test(
  'Windows Electron 辅助进程在 ASAR 中加载解包的 Sharp 并运行规范化源码',
  { timeout: 60_000, skip: process.platform !== 'win32' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-image-electron-'));
    try {
      const staging = join(directory, 'source');
      await mkdir(join(staging, 'node_modules'), { recursive: true });
      await writeFile(
        join(staging, 'package.json'),
        JSON.stringify({ name: 'limea-image-native-test', type: 'module', main: 'index.cjs' }),
      );
      await cp(resolve('out/execution/infrastructure/images/dsh'), join(staging, 'dsh'), {
        recursive: true,
      });
      const sharpBase = dirname(dirname(require.resolve('sharp')));
      await cp(sharpBase, join(staging, 'node_modules/sharp'), {
        recursive: true,
        dereference: true,
      });
      await cp(join(sharpBase, '../@img'), join(staging, 'node_modules/@img'), {
        recursive: true,
        dereference: true,
      });
      const sharpRequire = createRequire(require.resolve('sharp'));
      const libcRoot = dirname(dirname(sharpRequire.resolve('detect-libc')));
      await cp(libcRoot, join(staging, 'node_modules/detect-libc'), {
        recursive: true,
        dereference: true,
      });
      await cp(dirname(sharpRequire.resolve('semver')), join(staging, 'node_modules/semver'), {
        recursive: true,
        dereference: true,
      });
      await writeFile(
        join(staging, 'worker.cjs'),
        `
const {pathToFileURL}=require('node:url');
const {join}=require('node:path');
process.parentPort.on('message',()=>process.exit(process.exitCode||0));
(async()=>{
  const sharp=require('sharp');
  const {detectImage}=await import(pathToFileURL(join(__dirname,'dsh/image.js')).href);
  const {normalizeImage}=await import(pathToFileURL(join(__dirname,'dsh/normalization.js')).href);
  const input=await sharp({create:{width:20,height:12,channels:4,background:{r:60,g:120,b:180,alpha:0.4}}}).png().withMetadata({orientation:6}).toBuffer();
  const facts=await detectImage(input,{maxPixels:64000000,maxDimension:8192});
  const image=await normalizeImage(input,facts,{maxPixels:2048*2048,maxDimension:8192,maxBytes:4*1024*1024});
  const metadata=await sharp(image.data).metadata();
  process.parentPort.postMessage({width:image.width,height:image.height,alpha:metadata.hasAlpha,depth:metadata.depth,space:metadata.space,orientation:metadata.orientation,sharp:sharp.versions.sharp});
})().catch(error=>{process.parentPort.postMessage({error:String(error),stack:error.stack});process.exitCode=1});
`,
      );
      await writeFile(
        join(staging, 'index.cjs'),
        `
const {app,utilityProcess}=require('electron');
const {join}=require('node:path');
const {writeFileSync}=require('node:fs');
app.setPath('userData',process.env.LIMEA_IMAGE_NATIVE_DIRECTORY);
app.whenReady().then(()=>{
 const child=utilityProcess.fork(join(__dirname,'worker.cjs'),[],{stdio:'pipe'});
 let report={};let diagnostics='';
 child.on('message',value=>{report=value;child.postMessage({type:'finish'})});
 child.stderr.on('data',value=>{diagnostics+=String(value)});
 child.on('exit',code=>{writeFileSync(join(process.env.LIMEA_IMAGE_NATIVE_DIRECTORY,'report.json'),JSON.stringify({...report,code,diagnostics}));app.exit(code===0?0:1)});
});
`,
      );
      const archive = join(directory, 'app.asar');
      await createPackageWithOptions(staging, archive, {
        unpackDir: 'node_modules/{sharp,@img}/**/*',
      });
      const env: NodeJS.ProcessEnv = { ...process.env, LIMEA_IMAGE_NATIVE_DIRECTORY: directory };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(electronPath, [archive], {
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let diagnostics = '';
      child.stdout.on('data', (chunk) => {
        diagnostics += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        diagnostics += String(chunk);
      });
      const timer = setTimeout(() => child.kill(), 25_000);
      try {
        const [code] = await once(child, 'exit');
        const report = JSON.parse(
          await readFile(join(directory, 'report.json'), 'utf8').catch(() =>
            JSON.stringify({ diagnostics }),
          ),
        ) as Record<string, unknown>;
        assert.equal(code, 0, JSON.stringify({ report, diagnostics }));
        assert.deepEqual(
          {
            width: report['width'],
            height: report['height'],
            alpha: report['alpha'],
            depth: report['depth'],
            space: report['space'],
            sharp: report['sharp'],
          },
          { width: 12, height: 20, alpha: true, depth: 'uchar', space: 'srgb', sharp: '0.35.5' },
        );
        assert.equal(report['orientation'], undefined);
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null) child.kill();
      }
    } finally {
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-image-electron-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
