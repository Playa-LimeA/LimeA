import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnnouncementSnapshot } from '../../../../shared/contracts/announcements.ts';
import { getAnnouncementStore, selectAnnouncementMarkdown } from './announcement-store.ts';

const baseSnapshot: AnnouncementSnapshot = {
  revision: 1,
  phase: 'ready',
  source: 'github',
  unread: true,
  content: {
    source: 'github',
    revision: 4,
    noticeRevision: 3,
    markdown: { 'zh-CN': '# 公告', 'en-US': '# Announcement' },
    fetchedAt: '2026-12-03T00:00:00.000Z',
  },
};

test('公告订阅由同一桌面服务的侧栏共享，迟到的初次读取不会覆盖较新的事件', async () => {
  const initial = Promise.withResolvers<AnnouncementSnapshot>();
  const listeners = new Set<(snapshot: AnnouncementSnapshot) => void>();
  let reads = 0;
  const services = {
    getAnnouncementState() {
      reads += 1;
      return initial.promise;
    },
    onAnnouncementStateChanged(listener: (snapshot: AnnouncementSnapshot) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refreshAnnouncements: async () => baseSnapshot,
    acknowledgeAnnouncements: async () => baseSnapshot,
  };
  const sidebar = getAnnouncementStore(services);
  const teamSidebar = getAnnouncementStore(services);
  const detachSidebar = sidebar.subscribe(() => {});
  const detachTeamSidebar = teamSidebar.subscribe(() => {});
  assert.equal(listeners.size, 1);
  assert.equal(reads, 1);

  const current = { ...baseSnapshot, revision: 2, unread: false };
  for (const listener of listeners) listener(current);
  initial.resolve(baseSnapshot);
  await initial.promise;
  assert.equal(sidebar.getSnapshot().snapshot, current);
  assert.equal(teamSidebar.getSnapshot().snapshot, current);

  detachSidebar();
  assert.equal(listeners.size, 1);
  detachTeamSidebar();
  assert.equal(listeners.size, 0);
});

test('刷新传输失败时保留缓存，重试成功后清除错误', async () => {
  let failRefresh = true;
  const store = getAnnouncementStore({
    getAnnouncementState: async () => baseSnapshot,
    onAnnouncementStateChanged: () => () => {},
    async refreshAnnouncements() {
      if (failRefresh) throw new Error('IPC unavailable');
      return { ...baseSnapshot, revision: 2 };
    },
    acknowledgeAnnouncements: async () => baseSnapshot,
  });
  const detach = store.subscribe(() => {});
  await Promise.resolve();

  await store.refresh();
  assert.equal(store.getSnapshot().snapshot, baseSnapshot);
  assert.equal(store.getSnapshot().transportFailed, true);
  failRefresh = false;
  await store.refresh();
  assert.equal(store.getSnapshot().snapshot?.revision, 2);
  assert.equal(store.getSnapshot().transportFailed, false);
  detach();
});

test('英文公告留空时回退中文，空文档保持无可读正文', () => {
  const content = baseSnapshot.content!;
  assert.deepEqual(selectAnnouncementMarkdown(content, true), {
    language: 'en-US',
    text: '# Announcement',
  });
  assert.deepEqual(
    selectAnnouncementMarkdown(
      { ...content, markdown: { ...content.markdown, 'en-US': '\n' } },
      true,
    ),
    { language: 'zh-CN', text: '# 公告' },
  );
  assert.equal(
    selectAnnouncementMarkdown({ ...content, markdown: { 'zh-CN': '', 'en-US': '\n' } }, true),
    undefined,
  );
});
