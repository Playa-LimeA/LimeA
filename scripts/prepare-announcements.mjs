import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  getAnnouncementDocumentSha256,
  parseAnnouncementDocument,
  parseAnnouncementManifest,
} from '../src/main/announcements/announcement-feed.ts';

const bodyFiles = { 'zh-CN': 'zh-CN.md', 'en-US': 'en-US.md' };
const manifestFile = 'manifest.json';
const usage = [
  'node scripts/prepare-announcements.mjs --input-dir <directory> --out-dir <new-directory> --revision <integer> --notice-revision <integer>',
  'node scripts/prepare-announcements.mjs --check-dir <directory> [--expected-dir <directory>]',
].join('\n');

function parseRevision(value, label) {
  if (!/^(0|[1-9]\d*)$/.test(value ?? '') || !Number.isSafeInteger(Number(value))) {
    throw new Error(`${label} 需要填写十进制安全整数`);
  }
  return Number(value);
}

async function readBodies(directory) {
  return {
    'zh-CN': await readFile(join(directory, bodyFiles['zh-CN'])),
    'en-US': await readFile(join(directory, bodyFiles['en-US'])),
  };
}

function validateFiles(manifestBytes, bodies) {
  const manifest = parseAnnouncementManifest(manifestBytes);
  for (const [locale, filename] of Object.entries(bodyFiles)) {
    try {
      parseAnnouncementDocument(bodies[locale], manifest.sha256[locale]);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`${filename} 校验失败 (${detail})`, { cause: error });
    }
  }
  return manifest;
}

async function readBatch(directory) {
  const manifestBytes = await readFile(join(directory, manifestFile));
  const bodies = await readBodies(directory);
  const manifest = validateFiles(manifestBytes, bodies);
  return { manifest, files: { ...toBodyFiles(bodies), [manifestFile]: manifestBytes } };
}

function toBodyFiles(bodies) {
  return { [bodyFiles['zh-CN']]: bodies['zh-CN'], [bodyFiles['en-US']]: bodies['en-US'] };
}

async function writeBatch(outputDir, files) {
  const exists = await lstat(outputDir).then(
    () => true,
    (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
  if (exists) throw new Error('输出路径已存在，请选择一个新目录');
  const parent = dirname(outputDir);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, '.limea-announcement-'));
  try {
    for (const [filename, bytes] of Object.entries(files)) {
      await writeFile(join(staging, filename), bytes, { flag: 'wx' });
    }
    await rename(staging, outputDir);
  } catch (error) {
    await Promise.allSettled(Object.keys(files).map((filename) => unlink(join(staging, filename))));
    await rmdir(staging).catch(() => {});
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'input-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      revision: { type: 'string' },
      'notice-revision': { type: 'string' },
      'check-dir': { type: 'string' },
      'expected-dir': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const {
    'input-dir': inputDir,
    'out-dir': outputDir,
    revision,
    'notice-revision': noticeRevision,
    'check-dir': checkDir,
    'expected-dir': expectedDir,
  } = values;
  if (checkDir) {
    if ([inputDir, outputDir, revision, noticeRevision].some((value) => value !== undefined)) {
      throw new Error(usage);
    }
    const batch = await readBatch(checkDir);
    if (expectedDir) {
      const expected = await readBatch(expectedDir);
      for (const [filename, bytes] of Object.entries(batch.files)) {
        if (!bytes.equals(expected.files[filename])) throw new Error(`${filename} 与发布原件不同`);
      }
    }
    console.log(`公告 ${batch.manifest.revision} 校验通过`);
    return;
  }
  if (!inputDir || !outputDir || !revision || !noticeRevision || expectedDir !== undefined) {
    throw new Error(usage);
  }

  const releaseRevision = parseRevision(revision, 'revision');
  const releaseNoticeRevision = parseRevision(noticeRevision, 'noticeRevision');
  const bodies = await readBodies(inputDir);
  const manifestBytes = Buffer.from(
    `${JSON.stringify(
      {
        schemaVersion: 1,
        revision: releaseRevision,
        noticeRevision: releaseNoticeRevision,
        sha256: {
          'zh-CN': getAnnouncementDocumentSha256(bodies['zh-CN']),
          'en-US': getAnnouncementDocumentSha256(bodies['en-US']),
        },
      },
      null,
      2,
    )}\n`,
  );
  validateFiles(manifestBytes, bodies);
  const destination = resolve(outputDir);
  await writeBatch(destination, { ...toBodyFiles(bodies), [manifestFile]: manifestBytes });
  console.log(`公告 ${releaseRevision} 已准备在 ${destination}`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
