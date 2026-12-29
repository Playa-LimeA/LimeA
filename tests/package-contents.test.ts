import { gameInputSha256 } from '../src/main/computer/game-integrity.ts';
import { createHash } from 'node:crypto';
import { files as computerFiles } from '../src/main/computer/dsh/integrity.ts';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, unlink, rmdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { extractFile, listPackage, statFile } from '@electron/asar';
import { createPackagedWindowsSandboxHelper } from '../src/infrastructure/sandbox/packaged-windows-helper.ts';
import { windowsPeIdentity } from '../src/infrastructure/sandbox/windows-pe-identity.ts';

test(
  'Windows 安装包包含渲染入口与许可，并剔除已打入渲染产物的依赖目录',
  { skip: process.platform !== 'win32' || process.arch !== 'x64' },
  () => {
    const packageDirectory = resolve(process.env.LIMEA_TEST_PACKAGE_DIR ?? 'release/win-unpacked');
    const archive = resolve(packageDirectory, 'resources/app.asar');
    assert.equal(
      createHash('sha256')
        .update(
          readFileSync(
            join(packageDirectory, 'resources', 'game-input', 'win-x64', 'LimeAGame.exe'),
          ),
        )
        .digest('hex'),
      gameInputSha256,
    );
    const helperPath = join(packageDirectory, 'resources', 'computer-use', 'win-x64');
    for (const [name, digest] of Object.entries(computerFiles))
      assert.equal(
        createHash('sha256')
          .update(readFileSync(join(helperPath, name)))
          .digest('hex'),
        digest,
        name,
      );
    assert.equal(existsSync(join(helperPath, 'dsh-app-cast-helper.exe')), false);
    for (const name of ['Computer-Use-Windows.txt', 'DeepSeek-Harness-LICENSE.txt'])
      assert.deepEqual(
        extractFile(archive, join('LICENSES', name)),
        readFileSync(join('LICENSES', name)),
      );
    const duplicates = listPackage(archive, { isPack: false }).filter((entry) =>
      /[\\/]node_modules[\\/](?:antd|lucide-react|mermaid)$/.test(entry),
    );
    assert.deepEqual(duplicates, []);

    for (const file of [
      join('out', 'main', 'plugin-window.mjs'),
      join('out', 'preload', 'plugin-window.cjs'),
    ]) {
      const asset = statFile(archive, file);
      assert.ok('size' in asset && asset.size > 0, file);
    }
    for (const file of ['index.html', 'renderer-licenses.md']) {
      const entry = statFile(archive, join('out', 'renderer', file));
      assert.ok('size' in entry && entry.size > 0, file);
    }
    const aclHost = statFile(archive, join('out', 'main', 'windows-acl-command-host.cjs'));
    assert.ok('size' in aclHost && aclHost.size > 0, 'windows-acl-command-host.cjs');
    const unpacked = join(packageDirectory, 'resources/app.asar.unpacked/node_modules');
    // Koffi 3 ships a platform package when a prebuilt binary is available.
    const koffiBinary = [
      join(unpacked, '@koromix/koffi-win32-x64/win32_x64/koffi.node'),
      join(unpacked, 'koffi/build/koffi/win32_x64/koffi.node'),
    ].find(existsSync);
    assert.ok(koffiBinary && readFileSync(koffiBinary).length > 0, 'koffi.node unpacked');
    const catalogLicense = join('packages', 'model-catalog', 'LICENSE');
    assert.deepEqual(extractFile(archive, catalogLicense), readFileSync(catalogLicense));
    // 游戏中心的背景音乐按文件打包，音效内嵌进游戏中心的代码块。
    const entries = listPackage(archive, { isPack: false }).map((entry) =>
      entry.replaceAll('\\', '/'),
    );
    for (const track of ['draw-guess', 'undercover'])
      assert.ok(
        entries.some((entry) =>
          new RegExp(`/out/renderer/assets/${track}-[^/]+\\.ogg$`).test(entry),
        ),
        `${track} 背景音乐`,
      );
    const gameCenterChunk = entries.find((entry) =>
      /\/out\/renderer\/assets\/game-center-app-[^/]+\.js$/.test(entry),
    );
    assert.ok(gameCenterChunk, '游戏中心代码块');
    const appChunk = extractFile(archive, join(...gameCenterChunk.slice(1).split('/'))).toString(
      'utf8',
    );
    // Rollup can place the shared audio module in a direct dependency of the app chunk.
    const audioChunks = [appChunk];
    for (const match of appChunk.matchAll(/from\s*["']\.\/(game-center-[\w-]+\.js)["']/g)) {
      audioChunks.push(
        extractFile(archive, join('out', 'renderer', 'assets', match[1]!)).toString('utf8'),
      );
    }
    assert.ok(
      audioChunks.some((chunk) => chunk.includes('data:audio/ogg;base64,')),
      '音效已内嵌',
    );
  },
);

test(
  '打包版可从真实文件路径启动沙箱部署器并只读检查受保护程序',
  { skip: process.platform !== 'win32' || process.arch !== 'x64' },
  async () => {
    const packageDirectory = resolve(process.env.LIMEA_TEST_PACKAGE_DIR ?? 'release/win-unpacked');
    const executable = join(
      packageDirectory,
      'resources/app.asar.unpacked/out/main/sandbox-resources/srt-deploy.exe',
    );
    const identity = windowsPeIdentity(readFileSync(executable));
    const archive = resolve(packageDirectory, 'resources/app.asar');
    assert.ok(extractFile(archive, join('out', 'main', 'backend.cjs')).includes(identity));
    const helper = createPackagedWindowsSandboxHelper(executable, identity);
    const installed = await helper.resolve();
    if (installed !== null) assert.match(installed, /\\LimeA Sandbox\\[\da-f]{64}\\srt-win\.exe$/);
    await assert.rejects(createPackagedWindowsSandboxHelper(executable, '0'.repeat(64)).deploy(), {
      message: 'sandbox-deployer-untrusted',
    });

    const directory = await mkdtemp(join(await realpath(tmpdir()), 'limea-srt-integrity-'));
    const invalid = join(directory, 'srt-deploy.exe');
    try {
      await writeFile(invalid, 'invalid executable');
      await assert.rejects(createPackagedWindowsSandboxHelper(invalid, identity).resolve(), {
        message: 'sandbox-deployer-untrusted',
      });
    } finally {
      await unlink(invalid);
      await rmdir(directory);
    }
  },
);
