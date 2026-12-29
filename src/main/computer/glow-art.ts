import type { GlowEdges } from './glow.ts';

// A single, script-free frame. Only the narrow edge bands are visible. Extend
// missing sides past the clip so a spanning window has no seam between screens.
export function glowHtml(edges: GlowEdges, depth: number) {
  const inset = [edges.top, edges.right, edges.bottom, edges.left]
    .map((side) => (side ? '0' : '-60px'))
    .join(' ');
  return `<!doctype html><html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>LimeA Control Glow</title><style>
*{box-sizing:border-box;pointer-events:none}
body{margin:0;overflow:hidden;user-select:none;background:transparent}
.frame {
  position:absolute;inset:${inset};border-radius:min(16px,4vmin);
  --depth:${depth}px;
  --shine:color-mix(in oklab,var(--accent),white 50%);
  --ink:color-mix(in oklab,var(--accent),black 24%);
  --haze:color-mix(in srgb,var(--accent) 55%,transparent);
  --ribbon:linear-gradient(117deg,var(--shine),var(--accent) 15%,var(--ink) 32%,
    var(--accent) 50%,var(--shine) 65%,var(--accent) 82%,var(--ink));
  box-shadow:inset 0 0 7px 1px var(--haze);
  animation:appear 360ms ease-out both;
}
.frame::before,.frame::after{content:"";position:absolute;inset:0;border-radius:inherit}
.frame::before {
  --falloff:#000b 0,#0006 15%,#0002 48%,transparent 100%;
  background:var(--ribbon);
  mask:linear-gradient(to bottom,var(--falloff)) top/100% var(--depth) no-repeat,
    linear-gradient(to top,var(--falloff)) bottom/100% var(--depth) no-repeat,
    linear-gradient(to right,var(--falloff)) left/var(--depth) 100% no-repeat,
    linear-gradient(to left,var(--falloff)) right/var(--depth) 100% no-repeat;
}
.frame::after {
  padding:2px;
  background:linear-gradient(128deg,#fffa,transparent 9% 31%,#fff8 45%,transparent 60% 86%,#fffa),var(--ribbon);
  mask:linear-gradient(black,black) content-box,linear-gradient(black,black);
  mask-composite:exclude;
}
@keyframes appear{from{opacity:0}to{opacity:1}}
@media(prefers-reduced-motion:reduce){.frame{animation:none}}
</style><body><div class="frame" aria-hidden="true"></div></body></html>`;
}
