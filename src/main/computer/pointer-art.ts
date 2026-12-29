// Host-owned artwork only. The hotspot is the origin of .tip. The arrow sits
// just above it, opposite the normal Windows arrow; no OS cursor is replaced.
export const pointerHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>LimeA Pointer</title><style>
*{box-sizing:border-box;pointer-events:none}
body{margin:0;overflow:hidden;user-select:none;background:transparent}
.tip{
  position:absolute;left:var(--x);top:var(--y);
  --from:#ceffd7;--to:#3be4bb;--ink:#112e38;--edge:#fff;
  --label:#132b34;--text:#eafff8;--rim:#acffe6;--star:#76f6cc;
  --shadow:0 2px 3px #00163150;
}
@container style(--theme: light){
  .tip{--from:#90a6ff;--to:#4741ec;--ink:#29256f;
    --label:#5145df;--rim:#fff;--text:#fff;--star:#fff4ab}
}
@container style(--theme: scrapbook){
  .tip{--from:#fff5a6;--to:#ffae55;--ink:#393359;
    --label:#d9d2ff;--rim:#393359;--text:#302d4e;--star:#fff095;
    --shadow:1px 2px 0 #393359}
  .badge svg{stroke:#393359;stroke-width:1.3}
  .tip .badge{border-radius:8px;border-width:1.7px;transform:rotate(-5deg)}
}
.arrow{
  position:absolute;left:0;top:0;width:33px;height:33px;
  transform-origin:0 0;transform:scale(var(--sx),var(--sy));
  filter:drop-shadow(0 1px 1.5px #16153755)
}
.badge{
  position:absolute;left:var(--left);top:var(--top);
  display:flex;align-items:center;justify-content:center;gap:3px;
  width:66px;height:23px;border-radius:12px;
  background:var(--label);color:var(--text);border:1px solid var(--rim);
  box-shadow:var(--shadow);font:700 12px/1 "Segoe UI",sans-serif;letter-spacing:-.2px;
}
.badge svg{height:14px;width:14px;fill:var(--star)}
.wheel{display:none}
@container style(--gesture: up) or style(--gesture: down){
  .spark{display:none}.wheel{display:block}
}
@container style(--gesture: down){.badge svg{transform:rotate(180deg)}}
.ring{
  position:absolute;left:-17px;top:-17px;width:34px;height:34px;
  border:2px solid var(--to);border-radius:50%;opacity:0;
  box-shadow:0 0 0 1px #fff, inset 0 0 0 1px #fff9;
}
@container style(--gesture: click) or style(--gesture: drag){
  .ring{animation:var(--pulse) 480ms ease-out both}
}
@keyframes ping-a{from{transform:scale(.25);opacity:1}to{transform:scale(1);opacity:0}}
@keyframes ping-b{from{transform:scale(.25);opacity:1}to{transform:scale(1);opacity:0}}
@media(prefers-reduced-motion:reduce){.ring{animation:none}}
</style><body><div class="tip" aria-hidden="true">
<i class="ring"></i>
<svg class="arrow" viewBox="0 0 34 34" fill="none" stroke-linejoin="round">
  <defs>
    <linearGradient id="tip" x1="0" y1="0" x2=".7" y2="1">
      <stop stop-color="var(--from)"/><stop offset="1" stop-color="var(--to)"/>
    </linearGradient>
    <path id="dart" d="M4 4 29 14.8 19.2 17.4 25.5 25.5 21 29 14.8 20.7 9.9 28Z"/>
  </defs>
  <use href="#dart" stroke="var(--edge)" stroke-width="5.2"/>
  <use href="#dart" fill="url(#tip)" stroke="var(--ink)" stroke-width="1.9"/>
  <path d="M7.3 7.9 18 12.4" stroke="#fff" stroke-opacity=".72" stroke-width="1.6" stroke-linecap="round"/>
</svg>
<div class="badge">
  <svg viewBox="0 0 16 16" stroke-linejoin="round">
    <path class="spark" d="M6.6 1.9Q7.5 7.6 13 8.5 7.5 9.4 6.6 15 5.5 9.4.6 8.5 5.5 7.6 6.6 1.9ZM12.8.3Q13.3 3 15.6 3.4 13.3 3.8 12.8 6.2 12.4 3.8 10 3.4 12.4 3 12.8.3Z"/>
    <path class="wheel" d="M8 2 14 8H10V14H6V8H2Z"/>
  </svg>LimeA
</div></div></body></html>`;
