/* global document, MutationObserver, window */
const { ipcRenderer } = require('electron');

const pages = new Map();
let root;
let selectedPageId = null;

function createPage({ pageId, ticket, partition }) {
  if (pages.has(pageId)) return;
  if (!root) {
    root = document.createElement('div');
    root.id = 'retained-webview-root';
    document.body.append(root);
  }

  const wrapper = document.createElement('div');
  wrapper.dataset.retainedPage = pageId;
  wrapper.setAttribute('aria-hidden', 'true');
  const shadow = wrapper.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = 'webview { display: flex; width: 100%; height: 100%; border: 0; }';
  const guest = document.createElement('webview');
  guest.setAttribute('partition', partition);
  guest.setAttribute('src', `about:blank#${ticket}`);
  guest.tabIndex = -1;
  shadow.append(style, guest);
  pages.set(pageId, { wrapper, shadow, guest });
  root.append(wrapper);
  syncVisibility();
}

function syncVisibility() {
  const pageId = document.getElementById('browser-slot') ? selectedPageId : null;
  for (const [id, { wrapper, shadow, guest }] of pages) {
    const active = id === pageId;
    if (!active && shadow.activeElement === guest) guest.blur();
    wrapper.toggleAttribute('data-retained-active', active);
    wrapper.setAttribute('aria-hidden', String(!active));
    guest.tabIndex = active ? 0 : -1;
  }
}

function removePage(pageId) {
  const page = pages.get(pageId);
  if (!page) return;
  pages.delete(pageId);
  page.wrapper.remove();
}

ipcRenderer.on('limea-retained-webview-probe', (_event, request) => {
  switch (request.action) {
    case 'create':
      createPage(request);
      break;
    case 'show':
      selectedPageId = request.pageId;
      syncVisibility();
      break;
    case 'remove':
      removePage(request.pageId);
      break;
  }
});

window.addEventListener(
  'DOMContentLoaded',
  () => {
    const workspace = document.getElementById('workspace');
    if (workspace) new MutationObserver(syncVisibility).observe(workspace, { childList: true });
  },
  { once: true },
);
