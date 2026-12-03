import { WebContentsView, type BrowserWindow } from 'electron';
import { assertSamePendingApproval } from './approval-confirmation';
import { randomUUID } from 'node:crypto';
import type {
  ApprovalCardMount,
  ApprovalDecision,
  TeamGroupApprovalScope,
  ToolApproval,
} from '../../shared/contracts/approvals';
import { connectionApprovalPresentation } from '../../shared/approval-presentation';

function escape(value: string) {
  return value
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** An inline host surface. Plugin JS cannot access its DOM, decision nonce or webContents. */
export function createConnectionApprovalCards(options: {
  parent: () => BrowserWindow | null | undefined;
  lookup: (id: string, group?: TeamGroupApprovalScope) => Promise<ToolApproval>;
  icon: (
    tool: string,
  ) => Promise<
    import('../../shared/contracts/plugin-management').PluginToolPresentation | undefined
  >;
  decide: (input: ApprovalDecision) => Promise<unknown>;
}) {
  const cards = new Map<
    string,
    {
      view: WebContentsView;
      parent: BrowserWindow;
      seen: number;
      sessionId: string;
      groupKey: string | undefined;
      ready: boolean;
      expanded: boolean;
    }
  >();
  const pendingMounts = new Map<string, symbol>();
  let generation = 0;
  function remove(id: string) {
    pendingMounts.delete(id);
    const card = cards.get(id);
    if (!card) return;
    cards.delete(id);
    if (!card.parent.isDestroyed()) card.parent.contentView.removeChildView(card.view);
    if (!card.view.webContents.isDestroyed()) card.view.webContents.close();
  }
  const clear = () => {
    generation++;
    pendingMounts.clear();
    for (const id of cards.keys()) remove(id);
  };
  let observed: BrowserWindow | undefined;
  const didNavigate = (
    event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
  ) => {
    if (event.isMainFrame && !event.isSameDocument) clear();
  };
  function stopObserving() {
    if (observed && !observed.isDestroyed()) {
      observed.webContents.off('did-start-navigation', didNavigate);
      observed.off('closed', clear);
    }
    observed = undefined;
  }
  const timer = setInterval(() => {
    for (const [id, card] of cards)
      if (Date.now() - card.seen > 1500 || card.parent.isDestroyed()) remove(id);
  }, 500);
  timer.unref();
  return {
    async mount(input: ApprovalCardMount) {
      const parent = options.parent();
      if (!parent || parent.isDestroyed()) return;
      if (observed !== parent) {
        stopObserving();
        clear();
        observed = parent;
        parent.webContents.on('did-start-navigation', didNavigate);
        parent.once('closed', clear);
      }
      const numbers = Object.values(input.bounds);
      if (numbers.some((value) => !Number.isFinite(value)) || input.approvalId.length > 192)
        throw new Error('approval-invalid');
      if (!input.visible || input.bounds.width < 220 || input.bounds.height < 140) {
        remove(input.approvalId);
        return;
      }
      const [width = 0, height = 0] = parent.getContentSize();
      const zoom = parent.webContents.getZoomFactor();
      const x = input.bounds.x * zoom,
        y = input.bounds.y * zoom;
      const w = input.bounds.width * zoom,
        h = input.bounds.height * zoom;
      if (x < 0 || y < 0 || x + w > width + 1 || y + h > height + 1) {
        remove(input.approvalId);
        return;
      }
      const groupKey = JSON.stringify(input.group);
      let card = cards.get(input.approvalId);
      if (
        card &&
        (card.parent !== parent || card.sessionId !== input.sessionId || card.groupKey !== groupKey)
      ) {
        remove(input.approvalId);
        card = undefined;
      }
      if (!card) {
        if (pendingMounts.has(input.approvalId)) return;
        const token = Symbol();
        pendingMounts.set(input.approvalId, token);
        const revision = generation;
        const current = () =>
          revision === generation &&
          pendingMounts.get(input.approvalId) === token &&
          !parent.isDestroyed();
        try {
          const record = await options.lookup(input.approvalId, input.group);
          if (
            !current() ||
            record.request.approvalId !== input.approvalId ||
            record.sessionId !== input.sessionId ||
            !['connection-write', 'mcp-tool'].includes(record.kind ?? '') ||
            record.status !== 'pending'
          )
            return;
          if (cards.has(input.approvalId)) return;
          const metadata =
            record.kind === 'mcp-tool' ? undefined : await options.icon(record.toolName ?? '');
          const icon = metadata?.iconUrl;
          if (!current() || cards.has(input.approvalId)) return;
          const view = new WebContentsView({
            webPreferences: {
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              webSecurity: true,
            },
          });
          view.setBackgroundColor(input.dark ? '#232323' : '#ffffff');
          card = {
            view,
            parent,
            seen: Date.now(),
            sessionId: input.sessionId,
            groupKey,
            ready: false,
            expanded: false,
          };
          cards.set(input.approvalId, card);
          const created = card;
          const nonce = randomUUID();
          const en = input.language === 'en-US';
          const presentation = connectionApprovalPresentation(
            record,
            en,
            metadata?.pluginName ?? (en ? 'plugin' : '插件'),
            metadata?.title,
          );
          view.webContents.on('page-title-updated', (_event, title) => {
            created.expanded = title === 'expanded';
          });
          let deciding = false;
          view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
          view.webContents.on('will-navigate', (event) => {
            event.preventDefault();
            const approved = event.url === `https://approval.limea.invalid/${nonce}/allow`;
            if (
              (!approved && event.url !== `https://approval.limea.invalid/${nonce}/deny`) ||
              deciding ||
              cards.get(input.approvalId) !== created
            )
              return;
            deciding = true;
            void (async () => {
              const trusted = await view.webContents.executeJavaScript(
                'window.__decisionTrusted === true',
              );
              if (!trusted || parent.isDestroyed() || cards.get(input.approvalId) !== created)
                throw new Error('approval-invalid');
              const current = await options.lookup(input.approvalId, input.group);
              assertSamePendingApproval(record, current);
              if (parent.isDestroyed() || cards.get(input.approvalId) !== created)
                throw new Error('approval-expired');
              await options.decide({
                approvalId: input.approvalId,
                approved,
                ...(input.group && { group: input.group }),
              });
              remove(input.approvalId);
            })().catch(() => {
              deciding = false;
              void view.webContents
                .executeJavaScript("document.getElementById('error').hidden=false")
                .catch(() => {});
            });
          });
          const accent = /^[#a-z0-9.,()%\s-]{1,80}$/i.test(input.accent) ? input.accent : '#bd4562';
          const html = `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src limea-plugin:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>
        *{box-sizing:border-box}body{margin:0;padding:14px 16px;font:13px system-ui,sans-serif;color:${input.dark ? '#eee' : '#222'};background:${input.dark ? '#232323' : '#fff'};height:100vh;display:flex;flex-direction:column;gap:9px;border:1px solid ${input.dark ? '#444' : '#ddd'};border-radius:12px}header{display:flex;gap:9px;align-items:center;font-weight:600;font-size:14px}img{width:19px;height:19px;object-fit:contain}p{margin:0;color:${input.dark ? '#bcbcbc' : '#666'};overflow-wrap:anywhere}section{flex:1;min-height:0;overflow:auto}summary{cursor:pointer;color:${input.dark ? '#bcbcbc' : '#666'}}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12px system-ui;margin:8px 0}footer{display:flex;gap:8px;justify-content:flex-end}button{font:inherit;border:1px solid ${input.dark ? '#555' : '#ddd'};border-radius:7px;background:transparent;color:inherit;padding:6px 13px;cursor:pointer}#allow{background:${escape(accent)};color:contrast-color(${escape(accent)});border-color:transparent}button:focus-visible,summary:focus-visible{outline:2px solid ${escape(accent)};outline-offset:2px}#error{color:#dc5b6d}</style></head><body>
        <header>${icon?.startsWith('limea-plugin://') ? `<img alt="" src="${escape(icon)}">` : ''}<span>${escape(presentation.title)}</span></header>
        <p>${escape(presentation.summary)}</p><section><details><summary>${en ? 'View changes' : '查看修改内容'}</summary><pre>${escape(presentation.content || (en ? 'See the field changes below.' : '字段修改见下方详情。'))}</pre><details><summary>${en ? 'Technical details' : '技术详情'}</summary><pre>${escape(record.path + '\n' + record.inputJson)}</pre></details></details><p id="error" hidden>${en ? 'Request changed. Refresh and try again.' : '请求已变化，请刷新后重试。'}</p></section>
        <footer><button id="deny">${en ? 'Decline' : '拒绝'}</button><button id="allow">${en ? 'Allow once' : '允许本次'}</button></footer><script>const disclosure=document.querySelector('section > details');disclosure.ontoggle=()=>{document.title=disclosure.open?'expanded':'compact'};for(const id of ['allow','deny'])document.getElementById(id).addEventListener('click',event=>{if(!event.isTrusted)return;window.__decisionTrusted=true;location.href='https://approval.limea.invalid/${nonce}/'+id;});</script></body></html>`;
          try {
            await view.webContents.loadURL(
              `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
            );
            if (!view.webContents.isDestroyed()) view.webContents.setZoomFactor(zoom);
          } catch {
            if (cards.get(input.approvalId) === created) remove(input.approvalId);
            return;
          }
          if (cards.get(input.approvalId) !== created || parent.isDestroyed()) return;
          parent.contentView.addChildView(view);
          created.ready = true;
        } finally {
          if (pendingMounts.get(input.approvalId) === token) pendingMounts.delete(input.approvalId);
        }
      }
      card.seen = Date.now();
      if (card.ready) {
        if (card.view.webContents.getZoomFactor() !== zoom)
          card.view.webContents.setZoomFactor(zoom);
        card.view.setBounds({
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(w),
          height: Math.round(h),
        });
      }
      return card.expanded;
    },
    clear,
    dispose() {
      clear();
      stopObserving();
      clearInterval(timer);
    },
  };
}
