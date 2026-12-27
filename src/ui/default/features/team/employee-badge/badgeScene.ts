// Adapted from LimeAui's EmployeeBadge at fa05659.
import { spring } from 'motion';
import {
  ACESFilmicToneMapping,
  DirectionalLight,
  Group,
  MathUtils,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { makeHardware } from './badgeHardware';

export interface BadgeScene {
  paper: HTMLDivElement;
  turn(back: boolean): void;
  beginDrag(): void;
  drag(dx: number, dy: number): void;
  release(): void;
  dispose(): void;
}

export function createBadgeScene(
  container: HTMLDivElement,
  back: boolean,
  onLost: () => void,
): BadgeScene {
  const gl = new WebGLRenderer({ antialias: true, alpha: true });
  gl.toneMapping = ACESFilmicToneMapping;
  gl.toneMappingExposure = 0.84;
  const layer = document.createElement('div');
  layer.className = 'lui-badge-layers';
  const resources: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(resource: T) => {
    resources.push(resource);
    return resource;
  };
  const events = new AbortController();
  let frame = 0;
  let observer: ResizeObserver | undefined;
  let themeObserver: MutationObserver | undefined;
  function dispose() {
    cancelAnimationFrame(frame);
    observer?.disconnect();
    themeObserver?.disconnect();
    events.abort();
    layer.remove();
    resources.forEach((resource) => resource.dispose());
    gl.dispose();
    gl.forceContextLoss();
  }

  try {
    const projection = document.createElement('div');
    projection.className = 'lui-badge-projection';
    const paper = document.createElement('div');
    paper.className = 'lui-badge-paper';
    projection.append(paper);
    layer.append(projection, gl.domElement);
    container.append(layer);

    const scene = new Scene();
    const camera = new PerspectiveCamera(32, 1, 1, 30000);
    let expanded = false;
    let dragging = false;
    let scale = 1;
    let worldHeight = 0;
    let sizeDirty = true;
    function requestDraw() {
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function invalidateSize() {
      sizeDirty = true;
      requestDraw();
    }
    function resize() {
      const stage = container.getBoundingClientRect();
      if (!stage.width || !stage.height) {
        worldHeight = 0;
        return;
      }
      const viewport = layer.getBoundingClientRect();
      const left = stage.left - viewport.left;
      const top = stage.top - viewport.top;
      const dpr = window.devicePixelRatio;
      const snap = (px: number) => Math.round(px * dpr) / dpr;
      const cardWidth = snap(Math.min(stage.width * 0.82, stage.height * 0.85));
      scale = 1024 / cardWidth;
      worldHeight = stage.height * scale;
      const focalLength = stage.height / 2 / Math.tan(MathUtils.degToRad(camera.fov / 2));
      camera.position.z = focalLength * scale;
      // Both the print and hardware keep the original stage's optical center in the window.
      camera.setViewOffset(stage.width, stage.height, -left, -top, viewport.width, viewport.height);
      const ratio = Math.min(dpr, 2);
      if (
        gl.domElement.width !== Math.floor(viewport.width * ratio) ||
        gl.domElement.height !== Math.floor(viewport.height * ratio) ||
        gl.getPixelRatio() !== ratio
      ) {
        gl.setDrawingBufferSize(viewport.width, viewport.height, ratio);
      }
      projection.style.setProperty('--badge-perspective', `${focalLength}px`);
      projection.style.perspectiveOrigin = `${left + stage.width / 2}px ${top + stage.height / 2}px`;
      paper.style.width = `${cardWidth}px`;
      paper.style.left = `${snap(stage.left + (stage.width - cardWidth) / 2) - viewport.left}px`;
      paper.style.top = `${snap(stage.top + stage.height * 0.562 - 364 / scale) - viewport.top}px`;
      paper.style.setProperty('--badge-print-depth', `${2 / scale}px`);
    }
    function onScroll() {
      if (expanded) invalidateSize();
    }
    function setExpanded(next: boolean) {
      if (expanded === next) return;
      expanded = next;
      if (next) {
        layer.popover = 'manual';
        layer.showPopover();
      } else {
        layer.hidePopover();
        layer.removeAttribute('popover');
      }
      sizeDirty = true;
    }
    const room = new RoomEnvironment(),
      lighting = new PMREMGenerator(gl);
    try {
      scene.environment = own(lighting.fromScene(room, 0.04)).texture;
    } finally {
      room.dispose();
      lighting.dispose();
    }
    const key = new DirectionalLight(0xffffff, 1.15);
    key.position.set(-3, 5, 6);
    scene.add(key);
    const badge = new Group();
    scene.add(badge);
    const hardware = makeHardware(badge, own);
    scene.add(hardware.strap);

    let x = 0,
      y = 0,
      angle = back ? Math.PI : 0,
      target = angle;
    let dragX = 0,
      dragY = 0;
    let swing: { start: number; x: number; y: number; curve: ReturnType<typeof spring> } | null =
      null;
    let flip: { start: number; from: number; curve: ReturnType<typeof spring> } | null = null;
    function draw(time: number) {
      frame = 0;
      if (swing) {
        const state = swing.curve.next(time - swing.start);
        x = swing.x * (1 - state.value);
        y = swing.y * (1 - state.value);
        if (state.done) {
          swing = null;
          x = 0;
          y = 0;
        }
      }
      if (flip) {
        const state = flip.curve.next(time - flip.start);
        angle = flip.from + (target - flip.from) * state.value;
        if (state.done) {
          flip = null;
          angle = target;
        }
      }
      const resting = !dragging && !swing && !flip;
      setExpanded(dragging || swing !== null);
      // Changing the drawing buffer clears it. Resize and paint in the same frame.
      if (sizeDirty) {
        resize();
        sizeDirty = false;
      }
      if (!worldHeight) return;
      const roll = MathUtils.clamp(x / 1000, -0.26, 0.26);
      const pitch = MathUtils.clamp(y / 730, -0.22, 0.22);
      badge.position.set(x, -worldHeight * 0.062 + y, 0);
      badge.rotation.set(-pitch, angle + roll, -roll, 'ZXY');
      hardware.pose(worldHeight / 2, angle + roll);
      layer.dataset.resting = String(resting);
      paper.style.transform = resting
        ? 'none'
        : `translate(${x / scale}px, ${-y / scale}px) rotateZ(${roll}rad) rotateX(${pitch}rad) rotateY(${angle + roll}rad)`;
      gl.render(scene, camera);
      if (swing || flip) requestDraw();
    }
    let accent = '';
    function syncAccent() {
      const color = getComputedStyle(container).color;
      if (color === accent) return;
      accent = color;
      hardware.setAccent(color);
      requestDraw();
    }
    themeObserver = new MutationObserver(syncAccent);
    for (let node: HTMLElement | null = container; node; node = node.parentElement) {
      themeObserver.observe(node, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-scrapbook', 'style', 'class'],
      });
    }
    window
      .matchMedia('(prefers-color-scheme: dark)')
      .addEventListener('change', syncAccent, { signal: events.signal });
    syncAccent();
    observer = new ResizeObserver(invalidateSize);
    observer.observe(container);
    window.addEventListener('resize', invalidateSize, { signal: events.signal });
    document.addEventListener('scroll', onScroll, { capture: true, signal: events.signal });
    gl.domElement.addEventListener('webglcontextlost', onLost, { signal: events.signal });
    return {
      paper,
      turn(showBack) {
        target = showBack ? Math.PI : 0;
        flip = {
          start: performance.now(),
          from: angle,
          curve: spring({ keyframes: [0, 1], stiffness: 170, damping: 20, restDelta: 0.001 }),
        };
        requestDraw();
      },
      beginDrag() {
        dragging = true;
        swing = null;
        dragX = x;
        dragY = y;
      },
      drag(dx, dy) {
        x = dragX + dx * scale;
        y = dragY - dy * scale;
        requestDraw();
      },
      release() {
        dragging = false;
        swing = {
          start: performance.now(),
          x,
          y,
          curve: spring({ keyframes: [0, 1], stiffness: 125, damping: 9, restDelta: 0.001 }),
        };
        requestDraw();
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
