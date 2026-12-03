import { z } from 'zod';
import type { CharacterMarketSource } from './character-market.ts';

export const announcementNoticeRevisionSchema = z.number().int().nonnegative();

export interface AnnouncementContent {
  source: CharacterMarketSource;
  revision: number;
  noticeRevision: number;
  markdown: { 'zh-CN': string; 'en-US': string };
  fetchedAt: string;
}

export interface AnnouncementSnapshot {
  revision: number;
  phase: 'loading' | 'ready' | 'error' | 'unavailable';
  source: CharacterMarketSource | null;
  content?: AnnouncementContent;
  unread: boolean;
}

export interface AnnouncementApi {
  getAnnouncementState(): Promise<AnnouncementSnapshot>;
  onAnnouncementStateChanged(listener: (snapshot: AnnouncementSnapshot) => void): () => void;
  refreshAnnouncements(): Promise<AnnouncementSnapshot>;
  acknowledgeAnnouncements(noticeRevision: number): Promise<AnnouncementSnapshot>;
}
