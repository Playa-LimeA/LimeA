import type {
  BrowserSettings,
  BrowserPage,
  BrowserProfile,
} from '../../shared/contracts/browser.ts';

export interface BrowserStore {
  getBrowserSettings(): Promise<BrowserSettings>;
  saveBrowserSettings(input: BrowserSettings): Promise<BrowserSettings>;
  getBrowserProfile(sessionId: string): Promise<BrowserProfile>;
  listBrowserProfiles(): Promise<string[]>;
  listBrowserPages(sessionId: string): Promise<BrowserPage[]>;
  saveBrowserPage(page: BrowserPage): Promise<void>;
  updateBrowserPageFromHost(page: BrowserPage): Promise<void>;
  recoverBrowserPages(): Promise<void>;
  beginBrowserCookieClear(): Promise<void>;
  finishBrowserCookieClear(): Promise<void>;
  browserCookieClearPending(): Promise<boolean>;
}
