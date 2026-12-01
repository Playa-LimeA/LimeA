/// <reference lib="dom" />
import { ipcRenderer } from 'electron';
import { BROWSER_GUEST_IPC, type BrowserGuestCommand } from '../shared/protocol/browser-guest-ipc';

const anchorSelector = '.browser-surface[data-limea-browser-anchor]';
const splitterSelector = '.workspace-content-layout > .workspace-separator';

const guestLayout = `
  #limea-browser-webviews > [data-limea-browser-guest] {
    position: fixed;
    top: 0;
    left: 0;
    width: 1200px;
    height: 800px;
    overflow: hidden;
    opacity: 0;
    pointer-events: none;
    z-index: 1;
    -webkit-app-region: no-drag;
  }
  body:has(${anchorSelector}) #limea-browser-webviews > [data-limea-browser-guest-active] {
    position-anchor: --limea-browser-preview;
    inset: anchor(top) anchor(right) anchor(bottom) anchor(left);
    width: auto;
    height: auto;
    opacity: 1;
  }
  body:has(${anchorSelector}) #limea-browser-webviews
      > [data-limea-browser-guest-active]:not([data-limea-browser-guest-blocked]) {
    pointer-events: auto;
  }
  body:has(${splitterSelector}[data-separator='active']) #limea-browser-webviews
      > [data-limea-browser-guest-active]:not([data-limea-browser-guest-blocked]) {
    pointer-events: none;
  }
`;

interface GuestPage {
  ticket: string;
  wrapper: HTMLDivElement;
  shadow: ShadowRoot;
  guest: HTMLElement;
  blocked: boolean;
  inputSequence: number;
}

function mountGuestRoot() {
  const style = document.createElement('style');
  style.textContent = guestLayout;
  document.head.append(style);

  const root = document.createElement('div');
  root.id = 'limea-browser-webviews';
  document.body.append(root);

  const pages = new Map<string, GuestPage>();
  let shown: string | null = null;

  const sync = () => {
    const anchors = document.querySelectorAll<HTMLElement>(anchorSelector);
    const visiblePage = anchors.length === 1 ? anchors[0]?.dataset.limeaBrowserAnchor : undefined;
    const dragging = Boolean(
      document.querySelector(`${splitterSelector}[data-separator='active']`),
    );
    for (const [pageId, page] of pages) {
      const visible = pageId === shown && pageId === visiblePage;
      const blocked = !visible || page.blocked || dragging;
      page.wrapper.toggleAttribute('data-limea-browser-guest-active', visible);
      page.wrapper.toggleAttribute('data-limea-browser-guest-blocked', blocked);
      page.wrapper.setAttribute('aria-hidden', String(!visible));
      page.guest.tabIndex = blocked ? -1 : 0;
      page.guest.style.pointerEvents = blocked ? 'none' : '';
      if (blocked && page.shadow.activeElement === page.guest) page.guest.blur();
    }
  };

  const observer = new MutationObserver((records) => {
    const changed = records.some((record) => {
      if (record.type === 'attributes') {
        return (
          record.attributeName === 'data-limea-browser-anchor' ||
          (record.target instanceof Element && record.target.matches(splitterSelector))
        );
      }
      return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
        (node) =>
          node instanceof Element &&
          (node.matches(anchorSelector) || Boolean(node.querySelector(anchorSelector))),
      );
    });
    if (changed) sync();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-limea-browser-anchor', 'data-separator'],
  });

  ipcRenderer.on(BROWSER_GUEST_IPC.command, (_event, command: BrowserGuestCommand) => {
    switch (command.type) {
      case 'create': {
        const { pageId, ticket, partition } = command;
        if (pages.has(pageId)) return;
        const wrapper = document.createElement('div');
        wrapper.dataset.limeaBrowserGuest = pageId;
        const shadow = wrapper.attachShadow({ mode: 'closed' });
        const guest = document.createElement('webview');
        guest.setAttribute('partition', partition);
        guest.setAttribute('src', `about:blank#${ticket}`);
        // Forward candidate new tabs to the host's window-open policy.
        guest.setAttribute('allowpopups', '');
        guest.style.cssText = 'display: flex; width: 100%; height: 100%; border: 0';
        shadow.append(guest);
        pages.set(pageId, { ticket, wrapper, shadow, guest, blocked: false, inputSequence: 0 });
        sync();
        root.append(wrapper);
        break;
      }
      case 'show':
        shown = command.pageId;
        sync();
        break;
      case 'remove': {
        const page = pages.get(command.pageId);
        if (!page || page.ticket !== command.ticket) return;
        pages.delete(command.pageId);
        if (shown === command.pageId) shown = null;
        page.wrapper.remove();
        break;
      }
      case 'input': {
        const { pageId, ticket, sequence, blocked } = command;
        const page = pages.get(pageId);
        if (!page || page.ticket !== ticket || sequence <= page.inputSequence) return;
        page.inputSequence = sequence;
        page.blocked = blocked;
        sync();
        if (
          blocked &&
          (page.shadow.activeElement === page.guest ||
            page.guest.tabIndex !== -1 ||
            getComputedStyle(page.guest).pointerEvents !== 'none')
        ) {
          return;
        }
        ipcRenderer.send(BROWSER_GUEST_IPC.inputApplied, { pageId, ticket, sequence });
        break;
      }
    }
  });
  ipcRenderer.send(BROWSER_GUEST_IPC.ready);
}

export function installBrowserWebview(): void {
  const markDocument = () =>
    document.documentElement.setAttribute('data-limea-browser-webview', '');
  if (document.documentElement) markDocument();
  else {
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return;
      observer.disconnect();
      markDocument();
    });
    observer.observe(document, { childList: true });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountGuestRoot, { once: true });
  } else {
    mountGuestRoot();
  }
}
