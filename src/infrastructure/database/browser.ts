import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BrowserStore } from '../../application/ports/browser-store.ts';
import {
  browserSettingsSchema,
  browserPageSchema,
  DEFAULT_BROWSER_SETTINGS,
} from '../../shared/contracts/browser.ts';
import { fail } from './errors.ts';

type SyncStore = {
  [K in keyof BrowserStore]: (
    ...args: Parameters<BrowserStore[K]>
  ) => Awaited<ReturnType<BrowserStore[K]>>;
};
export function createBrowserRepositories(db: DatabaseSync): SyncStore {
  const settings = () => {
    const row = db.prepare('SELECT settings_json FROM browser_settings WHERE id=1').get();
    return row
      ? browserSettingsSchema.parse(JSON.parse(String(row.settings_json)))
      : { ...DEFAULT_BROWSER_SETTINGS };
  };
  return {
    getBrowserSettings: settings,
    saveBrowserSettings(input) {
      const value = browserSettingsSchema.parse(input);
      db.prepare(
        'INSERT INTO browser_settings(id,settings_json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET settings_json=excluded.settings_json',
      ).run(JSON.stringify(value));
      return value;
    },
    getBrowserProfile(sessionId) {
      if (!db.prepare('SELECT 1 FROM sessions WHERE session_id=?').get(sessionId))
        fail('browser-session-missing', '会话不存在');
      const existing = db
        .prepare('SELECT profile_id profileId, isolated FROM browser_sessions WHERE session_id=?')
        .get(sessionId);
      if (existing)
        return { profileId: String(existing.profileId), isolated: Boolean(existing.isolated) };
      const isolated = settings().isolateSessions;
      const profileId = isolated ? randomUUID() : 'shared';
      db.prepare('INSERT INTO browser_sessions VALUES(?,?,?)').run(
        sessionId,
        profileId,
        Number(isolated),
      );
      return { profileId, isolated };
    },
    listBrowserProfiles() {
      return [
        'shared',
        ...db
          .prepare("SELECT DISTINCT profile_id FROM browser_sessions WHERE profile_id <> 'shared'")
          .all()
          .map((row) => String(row.profile_id)),
      ];
    },
    listBrowserPages(sessionId) {
      return db
        .prepare(
          "SELECT page_json FROM browser_pages WHERE session_id=? AND status <> 'closed' ORDER BY rowid",
        )
        .all(sessionId)
        .map((row) => browserPageSchema.parse(JSON.parse(String(row.page_json))));
    },
    saveBrowserPage(input) {
      const page = browserPageSchema.parse(input);
      if (
        !db
          .prepare('SELECT 1 FROM browser_sessions WHERE session_id=? AND profile_id=?')
          .get(page.sessionId, page.profileId)
      )
        fail('browser-owner-mismatch', '页面归属不匹配');
      const old = db
        .prepare('SELECT session_id FROM browser_pages WHERE page_id=?')
        .get(page.pageId);
      if (old && old.session_id !== page.sessionId)
        fail('browser-owner-mismatch', '页面归属不匹配');
      if (!old) {
        const root =
          db
            .prepare('SELECT root_session_id FROM subagent_sessions WHERE child_session_id=?')
            .get(page.sessionId)?.root_session_id ?? page.sessionId;
        const count = db
          .prepare(
            "SELECT count(*) n FROM browser_pages p LEFT JOIN subagent_sessions s ON s.child_session_id=p.session_id WHERE coalesce(s.root_session_id,p.session_id)=? AND p.status <> 'closed'",
          )
          .get(root);
        if (Number(count?.n ?? 0) >= 8) fail('browser-tree-page-limit', '父子会话最多保留八个网页');
      }
      db.prepare(
        'INSERT INTO browser_pages VALUES(?,?,?,?) ON CONFLICT(page_id) DO UPDATE SET status=excluded.status,page_json=excluded.page_json',
      ).run(page.pageId, page.sessionId, page.status, JSON.stringify(page));
    },
    updateBrowserPageFromHost(input) {
      const page = browserPageSchema.parse(input);
      if (page.status !== 'live' && page.status !== 'suspended')
        fail('browser-event-invalid', '页面事件状态无效');
      // 状态事件只更新仍存在的开放页面；关闭是终态，不能被迟到通知重新打开。
      db.prepare(
        "UPDATE browser_pages SET status=?,page_json=? WHERE page_id=? AND session_id=? AND status <> 'closed' AND json_extract(page_json,'$.profileId')=?",
      ).run(page.status, JSON.stringify(page), page.pageId, page.sessionId, page.profileId);
    },
    recoverBrowserPages() {
      db.exec(
        "UPDATE browser_pages SET status='suspended', page_json=json_set(page_json,'$.status','suspended') WHERE status <> 'closed'",
      );
    },
    beginBrowserCookieClear() {
      db.exec('INSERT OR IGNORE INTO browser_cookie_clear VALUES(1)');
    },
    finishBrowserCookieClear() {
      db.exec('DELETE FROM browser_cookie_clear');
    },
    browserCookieClearPending() {
      return Boolean(db.prepare('SELECT 1 FROM browser_cookie_clear').get());
    },
  };
}
