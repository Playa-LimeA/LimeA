import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { AnnouncementSnapshot } from '../../shared/contracts/announcements.ts';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import { createAnnouncementCache, type AnnouncementCacheEntry } from './announcement-cache.ts';
import {
  announcementDocumentMaxBytes,
  announcementManifestMaxBytes,
  getAnnouncementDocumentSha256,
  parseAnnouncementDocument,
  parseAnnouncementManifest,
  type AnnouncementManifest,
} from './announcement-feed.ts';
import { createAnnouncementService } from './announcement-service.ts';
import { parseAnnouncementSources } from './announcement-sources.ts';

function release(revision: number, noticeRevision: number, zh: string, en: string) {
  const manifest: AnnouncementManifest = {
    schemaVersion: 1,
    revision,
    noticeRevision,
    sha256: {
      'zh-CN': getAnnouncementDocumentSha256(Buffer.from(zh)),
      'en-US': getAnnouncementDocumentSha256(Buffer.from(en)),
    },
  };
  return { 'manifest.json': JSON.stringify(manifest), 'zh-CN.md': zh, 'en-US.md': en };
}

function fixture(
  t: TestContext,
  options: {
    readSource?: () => Promise<CharacterMarketSource>;
    requestTimeoutMs?: number;
  } = {},
) {
  const requests: URL[] = [];
  const records: AnnouncementCacheEntry[] = [];
  const snapshots: AnnouncementSnapshot[] = [];
  const errors: unknown[] = [];
  let currentTime = 0;
  let published = release(1, 1, '# 公告\r\n', '# Announcement');
  let intercept: ((url: URL, signal: AbortSignal) => Promise<Response> | undefined) | undefined;
  let writeGate: Promise<void> | undefined;
  let onWrite: (() => void) | undefined;
  let writeFailure: Error | undefined;
  const service = createAnnouncementService({
    sources: parseAnnouncementSources({
      github: { repository: 'LimeA/public', ref: 'stable' },
      gitcode: { repository: 'LimeA/public-mirror', ref: 'stable' },
    }),
    readSource: options.readSource ?? (async () => 'github'),
    requestTimeoutMs: options.requestTimeoutMs,
    now: () => currentTime,
    async fetcher(input, init) {
      assert.ok(input instanceof URL);
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      assert.ok(init?.signal);
      requests.push(input);
      const intercepted = intercept?.(input, init.signal);
      if (intercepted) return intercepted;
      const name = input.pathname.split('/').at(-1)!;
      assert.ok(Object.hasOwn(published, name));
      return new Response(published[name as keyof typeof published]);
    },
    cache: {
      async read() {
        return records.at(-1) ?? null;
      },
      async write(entry) {
        onWrite?.();
        if (writeGate) await writeGate;
        if (writeFailure) throw writeFailure;
        records.push(entry);
      },
    },
    publish: (snapshot) => snapshots.push(snapshot),
    log: (error) => errors.push(error),
  });
  t.after(() => service.dispose());
  return {
    service,
    requests,
    records,
    snapshots,
    errors,
    filenames: () => requests.map((url) => url.pathname.split('/').at(-1)),
    setRelease(next: typeof published) {
      published = next;
    },
    intercept(next: typeof intercept) {
      intercept = next;
    },
    setTime(time: number) {
      currentTime = time;
    },
    waitToWrite(gate: Promise<void>, entered: () => void) {
      writeGate = gate;
      onWrite = entered;
    },
    failWrites(error?: Error) {
      writeFailure = error;
    },
  };
}

test('验证清单形状、版本、原始字节、大小和 UTF-8', () => {
  const published = release(2, 1, '正文\r\n', '');
  const bytes = Buffer.from(published['manifest.json']);
  const manifest = parseAnnouncementManifest(bytes);
  assert.equal(
    parseAnnouncementDocument(Buffer.from('正文\r\n'), manifest.sha256['zh-CN']).markdown,
    '正文\r\n',
  );
  assert.throws(
    () => parseAnnouncementDocument(Buffer.from('正文\n'), manifest.sha256['zh-CN']),
    /哈希/,
  );
  assert.equal(parseAnnouncementDocument(Buffer.alloc(0), manifest.sha256['en-US']).markdown, '');
  assert.throws(
    () => parseAnnouncementManifest(Buffer.alloc(announcementManifestMaxBytes + 1)),
    /大小/,
  );
  assert.throws(() =>
    parseAnnouncementManifest(Buffer.from(JSON.stringify({ ...manifest, extra: true }))),
  );
  assert.throws(() =>
    parseAnnouncementManifest(Buffer.from(JSON.stringify({ ...manifest, noticeRevision: 3 }))),
  );
  assert.throws(() =>
    parseAnnouncementManifest(Buffer.from(JSON.stringify({ ...manifest, revision: 2 ** 53 }))),
  );
  const invalidUtf8 = Buffer.of(0xff);
  assert.throws(() =>
    parseAnnouncementDocument(invalidUtf8, getAnnouncementDocumentSha256(invalidUtf8)),
  );
  assert.throws(
    () => parseAnnouncementDocument(Buffer.alloc(announcementDocumentMaxBytes + 1), ''),
    /大小/,
  );
});

test('优先从有效缓存复用未修改正文，变更文件缺失时保留整份快照', async (t) => {
  const f = fixture(t);
  assert.deepEqual(f.requests, []);
  const first = await f.service.start();
  assert.equal(first.phase, 'ready');
  assert.equal(first.unread, true);
  assert.deepEqual(f.filenames(), ['manifest.json', 'zh-CN.md', 'en-US.md']);
  assert.equal(
    f.requests[0]!.href,
    'https://raw.githubusercontent.com/LimeA/public/refs/heads/stable/announcements/manifest.json',
  );

  f.requests.length = 0;
  await f.service.refresh();
  assert.deepEqual(f.filenames(), ['manifest.json']);
  f.requests.length = 0;
  f.setRelease(release(2, 1, '# 中文勘误', '# Announcement'));
  const current = await f.service.refresh();
  assert.deepEqual(f.filenames(), ['manifest.json', 'zh-CN.md']);
  assert.equal(current.content?.revision, 2);

  f.setRelease(release(3, 3, '# 新公告', '# New announcement'));
  f.intercept((url) =>
    url.pathname.endsWith('en-US.md') ? Promise.resolve(new Response('内容不符')) : undefined,
  );
  const writes = f.records.length;
  const failed = await f.service.refresh();
  assert.equal(failed.phase, 'error');
  assert.deepEqual(failed.content, current.content);
  assert.equal(f.records.length, writes);
});

test('忽略滞后镜像并拒绝同版本冲突及公告版本倒退', async (t) => {
  const f = fixture(t);
  f.setRelease(release(3, 2, '# 公告', '# Announcement'));
  await f.service.start();
  f.setRelease(release(2, 1, '# 旧公告', '# Old announcement'));
  f.requests.length = 0;
  f.service.sourceChanged('gitcode');
  const mirror = await f.service.refresh();
  assert.equal(mirror.source, 'gitcode');
  assert.equal(mirror.content?.source, 'github');
  assert.equal(mirror.phase, 'ready');
  assert.deepEqual(f.filenames(), ['manifest.json']);
  assert.equal(
    f.requests[0]!.href,
    'https://raw.gitcode.com/LimeA/public-mirror/raw/stable/announcements/manifest.json',
  );

  f.setRelease(release(3, 2, '# 同版本冲突', '# Announcement'));
  assert.equal((await f.service.refresh()).phase, 'error');
  f.setRelease(release(4, 1, '# 公告', '# Announcement'));
  assert.equal((await f.service.refresh()).phase, 'error');
  assert.equal(f.records.length, 1);
});

test('仅确认当前公告版本，空正文无红点', async (t) => {
  const f = fixture(t);
  await f.service.start();
  f.setRelease(release(3, 3, '# 新公告', '# New announcement'));
  await f.service.refresh();
  assert.equal((await f.service.acknowledge(2)).unread, true);
  assert.equal(f.records.at(-1)?.lastReadNoticeRevision, 0);
  assert.equal((await f.service.acknowledge(1)).unread, true);
  assert.equal(f.records.at(-1)?.lastReadNoticeRevision, 0);
  assert.equal((await f.service.acknowledge(3)).unread, false);
  f.setRelease(release(4, 4, '', ''));
  assert.equal((await f.service.refresh()).unread, false);
  await f.service.acknowledge(4);
  assert.equal(f.records.at(-1)?.lastReadNoticeRevision, 3);
});

test('刷新写盘与并发确认按顺序合并，退出等待已入队写盘', async (t) => {
  const f = fixture(t);
  await f.service.start();
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  f.waitToWrite(gate.promise, entered.resolve);
  const acknowledge = f.service.acknowledge(1);
  await entered.promise;
  f.setRelease(release(2, 2, '# 新公告', '# New announcement'));
  const refresh = f.service.refresh();
  assert.equal(f.records.length, 1);
  gate.resolve();
  await Promise.all([refresh, acknowledge]);
  assert.equal(f.records.at(-1)?.manifest.revision, 2);
  assert.equal(f.records.at(-1)?.lastReadNoticeRevision, 1);

  const closingGate = Promise.withResolvers<void>();
  const closingEntered = Promise.withResolvers<void>();
  f.waitToWrite(closingGate.promise, closingEntered.resolve);
  const closingAck = f.service.acknowledge(2);
  await closingEntered.promise;
  const dispose = f.service.dispose();
  assert.equal(f.records.at(-1)?.lastReadNoticeRevision, 1);
  closingGate.resolve();
  await Promise.all([closingAck, dispose]);
  assert.equal(f.records.at(-1)?.lastReadNoticeRevision, 2);
});

test('原子写失败保留上一份已验证正文和已读状态，允许重试或切源', async (t) => {
  const f = fixture(t);
  const first = await f.service.start();
  f.failWrites(new Error('写盘失败'));
  await assert.rejects(f.service.acknowledge(1), /写盘失败/);
  assert.equal(f.service.getState().unread, true);
  f.setRelease(release(2, 2, '# 新公告', '# New announcement'));
  const failed = await f.service.refresh();
  assert.equal(failed.phase, 'error');
  assert.deepEqual(failed.content, first.content);
  assert.equal(f.records.length, 1);
  f.failWrites();
  f.service.sourceChanged('gitcode');
  assert.equal((await f.service.refresh()).content?.revision, 2);
  assert.equal((await f.service.acknowledge(2)).unread, false);
});

test('切源排在已开始的写盘之后，使用提交结果避免镜像回退', async (t) => {
  const f = fixture(t);
  await f.service.start();
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  f.waitToWrite(gate.promise, entered.resolve);
  f.setRelease(release(2, 2, '# 新公告', '# New announcement'));
  const previousSource = f.service.refresh();
  await entered.promise;
  f.setRelease(release(1, 1, '# 公告\r\n', '# Announcement'));
  f.service.sourceChanged('gitcode');
  const mirror = f.service.refresh();
  assert.equal(f.service.getState().source, 'github');
  gate.resolve();
  await previousSource;
  const state = await mirror;
  assert.equal(state.source, 'gitcode');
  assert.equal(state.content?.source, 'github');
  assert.equal(state.content?.revision, 2);
  assert.equal(f.records.length, 2);
});

test('首启读取已保存来源，切源中止迟到的旧请求', async (t) => {
  const f = fixture(t, { readSource: async () => 'gitcode' });
  const delayed = Promise.withResolvers<Response>();
  const entered = Promise.withResolvers<AbortSignal>();
  f.intercept((url, signal) => {
    if (url.hostname !== 'raw.gitcode.com') return undefined;
    entered.resolve(signal);
    return delayed.promise;
  });
  const startup = f.service.start();
  const signal = await entered.promise;
  assert.equal(f.service.getState().source, 'gitcode');
  f.service.sourceChanged('github');
  const ready = await f.service.refresh();
  assert.equal(ready.content?.source, 'github');
  assert.equal(signal.aborted, true);
  delayed.resolve(new Response(release(4, 4, '', '')['manifest.json']));
  await startup;
  assert.equal(f.records.length, 1);
});

test('休眠后只补查一次并与手动检查合并', async (t) => {
  const f = fixture(t);
  await f.service.start();
  f.requests.length = 0;
  f.setTime(4 * 60 * 60 * 1000);
  f.service.resume();
  f.service.resume();
  await f.service.refresh();
  assert.deepEqual(f.filenames(), ['manifest.json']);
});

test('请求总时限覆盖挂起的响应体，超时后可以重试', async (t) => {
  const f = fixture(t, { requestTimeoutMs: 25 });
  await f.service.start();
  f.setRelease(release(2, 2, '慢响应', '# Announcement'));
  f.intercept((url) =>
    url.pathname.endsWith('zh-CN.md')
      ? Promise.resolve(new Response(new ReadableStream({ start() {} })))
      : undefined,
  );
  // AbortSignal.timeout 本身不保持 Node 测试进程运行。
  const watchdog = new AbortController();
  void delay(1000, undefined, { signal: watchdog.signal }).catch(() => {});
  t.after(() => watchdog.abort());
  const failed = await f.service.refresh();
  assert.equal(failed.phase, 'error');
  assert.equal(failed.content?.revision, 1);
  f.intercept(undefined);
  assert.equal((await f.service.refresh()).content?.revision, 2);
});

test('缓存可重启恢复已读状态，损坏后自动刷新并原子覆盖', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-announcements-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'announcements.json');
  const cache = createAnnouncementCache({ filePath });
  assert.equal(await cache.read(), null);
  const published = release(1, 1, '# 公告\r\n', '');
  const buildService = () =>
    createAnnouncementService({
      sources: { github: { repository: 'LimeA/public', ref: 'main' } },
      cache,
      readSource: async () => 'github',
      fetcher: async (input) => {
        const name = (input as URL).pathname.split('/').at(-1) as keyof typeof published;
        return new Response(published[name]);
      },
      publish() {},
    });
  const first = buildService();
  t.after(() => first.dispose());
  await first.start();
  await first.acknowledge(1);
  await first.dispose();
  assert.deepEqual(await readdir(dir), ['announcements.json']);

  const restarted = buildService();
  t.after(() => restarted.dispose());
  const ready = await restarted.start();
  assert.equal(ready.unread, false);
  assert.equal(ready.content?.markdown['zh-CN'], published['zh-CN.md']);
  await restarted.dispose();

  const damaged = JSON.parse(await readFile(filePath, 'utf8'));
  damaged.documents['zh-CN'] = Buffer.from('不同字节').toString('base64');
  await writeFile(filePath, JSON.stringify(damaged));
  await assert.rejects(cache.read(), /哈希/);
  const recovering = buildService();
  t.after(() => recovering.dispose());
  assert.equal((await recovering.start()).unread, true);
  assert.equal((await cache.read())?.documents['zh-CN'].markdown, '# 公告\r\n');
});
