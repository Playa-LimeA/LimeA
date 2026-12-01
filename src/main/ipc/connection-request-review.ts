import { BrowserWindow } from 'electron';

let reviewOpen = false;

function displayText(value: string): string {
  return value.replace(
    // Show non-printing characters literally so the review cannot hide them.
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\p{Surrogate}]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function text(value: string): string {
  return displayText(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

interface RequestReviewOptions {
  parent: BrowserWindow;
  title: string;
  introduction: string;
  requestText: string;
  confirmLabel: string;
  declineLabel?: string;
  locale?: 'zh-CN' | 'en-US';
  expiresAt?: number;
}

export async function reviewConnectionRequest(options: RequestReviewOptions): Promise<boolean> {
  return (await reviewIsolatedRequest(options)) === 'allow';
}

/** A host-owned, isolated review window; the plugin renderer never receives its handle. */
export async function reviewIsolatedRequest(
  options: RequestReviewOptions,
): Promise<'allow' | 'deny' | 'cancel' | null> {
  const expiresAt = options.expiresAt ?? Date.now() + 10 * 60_000;
  if (reviewOpen || options.parent.isDestroyed() || expiresAt <= Date.now()) return null;
  reviewOpen = true;
  try {
    return await new Promise<'allow' | 'deny' | 'cancel' | null>((resolve) => {
      let finished = false;
      let reviewing = false;
      const review = new BrowserWindow({
        parent: options.parent,
        modal: true,
        show: false,
        width: 780,
        height: 760,
        minWidth: 400,
        minHeight: 400,
        title: options.title,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          devTools: false,
        },
      });
      review.setMenuBarVisibility(false);
      const onParentClose = () => finish(null);
      const timeout = setTimeout(() => finish(null), expiresAt - Date.now());
      function finish(decision: 'allow' | 'deny' | 'cancel' | null) {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        options.parent.removeListener('closed', onParentClose);
        if (!review.isDestroyed()) review.destroy();
        resolve(decision);
      }
      options.parent.once('closed', onParentClose);
      review.once('closed', () => finish('cancel'));
      review.once('unresponsive', () => finish(null));
      review.webContents.once('render-process-gone', () => finish(null));
      review.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      review.webContents.on('will-navigate', (event) => {
        event.preventDefault();
        if (event.url === 'https://review.limea.invalid/cancel') return finish('cancel');
        if (event.url === 'https://review.limea.invalid/deny' && options.declineLabel)
          return finish('deny');
        if (event.url !== 'https://review.limea.invalid/confirm' || reviewing) return;
        reviewing = true;
        void review.webContents
          .executeJavaScript(
            `(() => {
          const body = document.getElementById('request');
          const checked = document.getElementById('acknowledge');
          const button = document.getElementById('confirm');
          return Boolean(body && checked && button && checked.checked && !button.disabled &&
            body.scrollTop + body.clientHeight >= body.scrollHeight - 2);
        })()`,
          )
          .then((accepted: unknown) =>
            finish(accepted === true && !options.parent.isDestroyed() ? 'allow' : null),
          )
          .catch(() => finish(null));
      });
      const label = (zh: string, en: string) =>
        options.locale === 'zh-CN' ? zh : options.locale === 'en-US' ? en : zh + ' / ' + en;
      const decline = options.declineLabel
        ? `<button id="deny" type="button">${text(options.declineLabel)}</button>`
        : '';
      const html = `<!doctype html><html lang="${options.locale ?? 'zh-CN'}"><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
        <title>${text(options.title)}</title><style>
        *{box-sizing:border-box}body{font:14px system-ui,sans-serif;background:#171717;color:#eee;margin:0;padding:24px;display:flex;flex-direction:column;height:100vh;gap:14px}
        h1{font-size:19px;margin:0}p{margin:0;line-height:1.5}#request{flex:1;min-height:100px;margin:0;padding:14px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:#222;border:1px solid #555;border-radius:8px;user-select:text;unicode-bidi:plaintext;direction:ltr}
        label{display:flex;gap:8px;align-items:flex-start;line-height:1.45}footer{display:flex;justify-content:flex-end;gap:10px}button{font:inherit;padding:8px 14px;border:1px solid #777;border-radius:7px;background:#252525;color:#eee;cursor:pointer}button:disabled{opacity:.4;cursor:not-allowed}button:focus-visible,input:focus-visible{outline:2px solid #bce67e;outline-offset:3px}
        </style></head><body><h1>${text(options.title)}</h1><p>${text(options.introduction)}</p>
        <p>${label('请滚动查看完整内容。', 'Scroll through the complete request.')}</p><pre id="request" tabindex="0" aria-label="${label('完整请求', 'Complete request')}"></pre>
        <label><input id="acknowledge" type="checkbox" disabled> ${label('我已查看完整内容并理解本次操作。', 'I have reviewed the complete request.')}</label>
        <footer><button id="cancel" type="button">${label('取消', 'Cancel')}</button>${decline}<button id="confirm" type="button" disabled>${text(options.confirmLabel)}</button></footer>
        <script>
          const body=document.getElementById('request'),ack=document.getElementById('acknowledge'),confirm=document.getElementById('confirm');
          let ready=false;
          function sync(){const end=ready&&body.scrollTop+body.clientHeight>=body.scrollHeight-2;if(!end)ack.checked=false;ack.disabled=!end;confirm.disabled=!end||!ack.checked;}
          body.addEventListener('review-ready',()=>{ready=true;sync();},{once:true});
          body.addEventListener('scroll',sync);ack.addEventListener('change',sync);
          window.addEventListener('resize',sync);
          document.getElementById('cancel').addEventListener('click',()=>{location.href='https://review.limea.invalid/cancel';});
          document.getElementById('deny')?.addEventListener('click',()=>{location.href='https://review.limea.invalid/deny';});
          confirm.addEventListener('click',()=>{if(!confirm.disabled)location.href='https://review.limea.invalid/confirm';});
        </script></body></html>`;
      void review
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
        .then(async () => {
          if (finished || options.parent.isDestroyed()) return finish(null);
          // Pass user content only as a quoted string. The data URL holds a small template.
          await review.webContents.executeJavaScript(`(() => {
            const request = document.getElementById('request');
            request.textContent = ${JSON.stringify(displayText(options.requestText))};
            request.dispatchEvent(new Event('review-ready'));
          })()`);
          if (finished || options.parent.isDestroyed()) finish(null);
          else review.show();
        })
        .catch(() => finish(null));
    });
  } catch {
    return null;
  } finally {
    reviewOpen = false;
  }
}
