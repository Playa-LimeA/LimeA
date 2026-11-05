import type { BrowserUiReply } from '../../../../../shared/contracts/browser';

export interface BrowserNavigation {
  sessionId: string;
  pageId: string;
  requestId: string;
}

/** Prefer the actual controlled page, never the renderer's currently selected tab. */
export function browserStatus(reply: BrowserUiReply, sessionId: string) {
  const pages =
    reply.pages?.filter((page) => page.sessionId === sessionId && page.status !== 'closed') ?? [];
  const controlled = pages.find(
    (page) =>
      page.status === 'live' &&
      reply.states?.some((state) => state.pageId === page.pageId && state.controlled),
  );
  const page =
    controlled ?? pages.find((page) => page.pageId === reply.display?.pageId) ?? pages[0];
  return page
    ? { pageId: page.pageId, title: page.title, url: page.url, controlled: Boolean(controlled) }
    : null;
}
