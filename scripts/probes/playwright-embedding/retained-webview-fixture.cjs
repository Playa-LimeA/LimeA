const contentSecurityPolicy =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' limea-plugin:; style-src 'self' 'unsafe-inline' limea-plugin:; img-src 'self' data: https: limea-plugin:; font-src 'self' data: limea-plugin:; media-src 'self' blob: limea-plugin:; connect-src 'self' limea-plugin:; frame-src http://127.0.0.1:*; object-src 'none'; base-uri 'self'";

function createHostHtml() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy}">
    <title>Retained browser layout probe</title>
    <style>
      html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; }
      #workspace {
        --right-pane-width: 400px;
        display: grid;
        grid-template-columns: minmax(0, 1fr) 8px var(--right-pane-width);
        height: 100%;
      }
      #chat-pane { min-width: 0; padding: 16px; background: #f2f5f9; }
      #splitter { background: #77859b; cursor: col-resize; touch-action: none; user-select: none; }
      #splitter[data-dragging] { background: #34435a; }
      #browser-slot { min-width: 0; background: #e5ebe8; anchor-name: --limea-browser-slot; }
      [data-retained-page] {
        position: fixed;
        top: 0;
        left: 0;
        width: 1200px;
        height: 800px;
        overflow: hidden;
        opacity: 0;
        pointer-events: none;
      }
      body:has(#browser-slot) [data-retained-page][data-retained-active] {
        position-anchor: --limea-browser-slot;
        inset: anchor(top) anchor(right) anchor(bottom) anchor(left);
        width: auto;
        height: auto;
        opacity: 1;
        pointer-events: auto;
      }
      body:has(#splitter[data-dragging]) [data-retained-page][data-retained-active] {
        pointer-events: none;
      }
    </style>
    <script src="./fixture.js" defer></script>
  </head>
  <body>
    <main id="workspace">
      <section id="chat-pane">Chat layout</section>
      <div id="splitter" role="separator" aria-orientation="vertical"></div>
      <section id="browser-slot" aria-label="Browser slot"></section>
    </main>
  </body>
</html>`;
}

const fixtureScript = `
const workspace = document.getElementById('workspace');
const splitter = document.getElementById('splitter');
let drag;
let dragFrame;
let pointerX = null;
let sampleFrame;
let samples = [];

function applyWidth() {
  dragFrame = undefined;
  if (!drag) return;
  const requestedWidth = drag.startWidth - (drag.latestX - drag.startX);
  const width = Math.min(Math.max(160, drag.maxWidth), Math.max(160, requestedWidth));
  workspace.style.setProperty('--right-pane-width', width + 'px');
}

splitter.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || drag) return;
  drag = {
    id: event.pointerId,
    startX: event.clientX,
    latestX: event.clientX,
    startWidth: document.getElementById('browser-slot').getBoundingClientRect().width,
    maxWidth: workspace.clientWidth - splitter.offsetWidth - 160,
  };
  pointerX = event.clientX;
  splitter.setPointerCapture(event.pointerId);
  splitter.toggleAttribute('data-dragging', true);
  event.preventDefault();
});

splitter.addEventListener('pointermove', (event) => {
  if (drag?.id !== event.pointerId) return;
  pointerX = event.clientX;
  drag.latestX = pointerX;
  if (dragFrame === undefined) dragFrame = requestAnimationFrame(applyWidth);
});

function finishDrag(event) {
  if (drag?.id !== event.pointerId) return;
  if (event.type === 'pointerup') {
    pointerX = event.clientX;
    drag.latestX = pointerX;
  }
  cancelAnimationFrame(dragFrame);
  applyWidth();
  drag = undefined;
  splitter.removeAttribute('data-dragging');
}

splitter.addEventListener('pointerup', finishDrag);
splitter.addEventListener('pointercancel', finishDrag);
splitter.addEventListener('lostpointercapture', finishDrag);

function bounds(rect) {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

window.retainedProbe = {
  startSample(pageId) {
    cancelAnimationFrame(sampleFrame);
    samples = [];
    if (!drag) pointerX = null;
    let previous;
    function sample(timestamp) {
      const slot = document.getElementById('browser-slot');
      const active = [...document.querySelectorAll('[data-retained-page][data-retained-active]')]
        .find((element) => element.dataset.retainedPage === pageId);
      const anchor = slot.getBoundingClientRect();
      const splitterRight = splitter.getBoundingClientRect().right;
      const wrapper = active?.getBoundingClientRect();
      samples.push({
        timestamp,
        intervalMs: previous === undefined ? null : timestamp - previous,
        pointerX,
        splitterRight,
        dragging: drag !== undefined,
        anchor: bounds(anchor),
        wrapper: wrapper ? bounds(wrapper) : null,
        maxEdgeError: wrapper ? Math.max(
          Math.abs(wrapper.left - anchor.left),
          Math.abs(wrapper.top - anchor.top),
          Math.abs(wrapper.right - anchor.right),
          Math.abs(wrapper.bottom - anchor.bottom),
        ) : null,
        overlapPx: wrapper ? Math.max(0, splitterRight - wrapper.left) : null,
      });
      previous = timestamp;
      sampleFrame = requestAnimationFrame(sample);
    }
    sampleFrame = requestAnimationFrame(sample);
  },

  stopSample() {
    cancelAnimationFrame(sampleFrame);
    sampleFrame = undefined;
    return samples;
  },
};
`;

module.exports = { createHostHtml, fixtureScript };
