import { execFile } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { parse } from 'yaml';
import {
  getUpdateArtifactUrl,
  parseSignedUpdateManifest,
  parseUpdateTrust,
} from '../src/main/updates/update-manifest.ts';

const sources = ['github', 'gitcode'];
const execute = promisify(execFile);
const usage =
  'node scripts/sign-app-update.mjs --tag v<version> --installer <exe> --metadata <latest.yml> --notes <text-file> --private-key <pem-file> --out-dir <new-directory>';

async function readProductVersion(installer) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) {
    throw new Error('请在 Windows 发布环境中核对安装包产品版本并签发');
  }
  const powershell = join(
    process.env.SystemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const { stdout } = await execute(
    powershell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::Write([Diagnostics.FileVersionInfo]::GetVersionInfo($env:LIMEA_UPDATE_INSTALLER_PATH).ProductVersion)',
    ],
    {
      env: { ...process.env, LIMEA_UPDATE_INSTALLER_PATH: installer },
      windowsHide: true,
      timeout: 15_000,
    },
  );
  return stdout.trim();
}

async function verifyBuild(installer, metadata, tag) {
  const version = metadata?.version;
  const name = basename(installer);
  if (
    typeof version !== 'string' ||
    tag !== `v${version}` ||
    name !== `LimeA-Setup-${version}-x64.exe`
  ) {
    throw new Error('发行标签、打包版本或 Windows x64 安装包文件名不匹配');
  }
  const entry = metadata.files?.[0];
  if (
    metadata.packages != null ||
    !Array.isArray(metadata.files) ||
    metadata.files.length !== 1 ||
    entry?.url !== name ||
    metadata.path !== name ||
    !Number.isSafeInteger(entry.size) ||
    entry.size <= 0 ||
    typeof entry.sha512 !== 'string' ||
    entry.sha512 !== metadata.sha512
  ) {
    throw new Error('构建元数据需要包含与安装包匹配的唯一完整 NSIS 文件');
  }
  if ((await readProductVersion(installer)) !== version) {
    throw new Error('安装包产品版本与构建元数据不匹配');
  }
  let size = 0;
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(installer)) {
    size += chunk.length;
    hash.update(chunk);
  }
  const sha512 = hash.digest('base64');
  if (size !== entry.size || sha512 !== entry.sha512) {
    throw new Error('实际安装包大小或 SHA-512 与构建元数据不匹配');
  }
  return { name, version, size, sha512, releaseDate: metadata.releaseDate };
}

async function writeManifests(outputDir, manifests) {
  const outputExists = await lstat(outputDir).then(
    () => true,
    (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
  if (outputExists) throw new Error('签发输出路径已存在，请选择一个新目录');
  const parent = dirname(outputDir);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, '.limea-update-'));
  try {
    for (const { source, manifest } of manifests) {
      const dir = join(staging, source);
      await mkdir(dir);
      await writeFile(join(dir, 'update.json'), manifest, { flag: 'wx' });
    }
    await rename(staging, outputDir);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

function readTrust() {
  try {
    return parseUpdateTrust(JSON.parse(process.env.LIMEA_APP_UPDATE_TRUST ?? ''));
  } catch {
    throw new Error('需要与正式构建一致的有效 LIMEA_APP_UPDATE_TRUST 配置');
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      tag: { type: 'string' },
      installer: { type: 'string' },
      metadata: { type: 'string' },
      notes: { type: 'string' },
      'private-key': { type: 'string' },
      'out-dir': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const { tag, installer, metadata, notes, 'private-key': keyPath, 'out-dir': outputDir } = values;
  if (!tag || !installer || !metadata || !notes || !keyPath || !outputDir) throw new Error(usage);
  const trust = readTrust();
  const privateKey = createPrivateKey(await readFile(keyPath));
  if (
    privateKey.asymmetricKeyType !== 'ed25519' ||
    !createPublicKey(privateKey).equals(trust.publicKey)
  ) {
    throw new Error('签发私钥与构建配置中的 Ed25519 公钥不匹配');
  }
  const build = await verifyBuild(
    resolve(installer),
    parse(await readFile(metadata, 'utf8'), { maxAliasCount: 0 }),
    tag,
  );
  const releaseNotes = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(notes));
  const manifests = sources.map((source) => {
    const payload = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        source,
        channel: 'stable',
        version: build.version,
        platform: 'win32',
        arch: 'x64',
        artifactUrl: getUpdateArtifactUrl(trust, source, build.version, build.name).href,
        size: build.size,
        sha512: build.sha512,
        releaseDate: build.releaseDate,
        notes: releaseNotes,
      }),
    );
    const manifest = Buffer.from(
      `${JSON.stringify({
        payload: payload.toString('base64'),
        signature: sign(null, payload, privateKey).toString('base64'),
      })}\n`,
    );
    parseSignedUpdateManifest(manifest, trust, source);
    return { source, manifest };
  });
  await writeManifests(resolve(outputDir), manifests);
  console.log(`已签发 ${tag} 的 GitHub 和 GitCode 更新清单`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
