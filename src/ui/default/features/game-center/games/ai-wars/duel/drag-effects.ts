// Pixi's CSP compatibility module replaces dynamic shader code generation with static functions.
import 'pixi.js/unsafe-eval';
import { autoDetectRenderer, Container, Graphics, Sprite, Text, Texture } from 'pixi.js';

export type Point = { x: number; y: number };
type Pose = Point & { angle: number; scale: number };
const ink = 0x38315f;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// The table always has a 16:9 aspect ratio. No ticker runs while the hand is idle.
export async function createDragEffects() {
  const renderer = await autoDetectRenderer({
    preference: ['webgl', 'canvas'],
    width: 1600,
    height: 900,
    resolution: Math.min(1.5, window.devicePixelRatio),
    backgroundAlpha: 0,
    antialias: true,
    eventFeatures: { move: false, click: false, wheel: false, globalMove: false },
  });
  const canvas = renderer.canvas as HTMLCanvasElement;
  const stage = new Container();
  const card = new Container();
  const ribbon = new Graphics();
  const sparks = new Graphics();
  const backing = new Graphics();
  const image = new Sprite();
  const cost = new Graphics();
  const amount = new Text({
    style: { fill: 0xffffff, fontSize: 26, fontWeight: 'bold', fontFamily: 'sans-serif' },
  });
  amount.anchor.set(0.5);
  amount.position.set(-76, -116);
  const label = new Text({
    text: '',
    style: {
      fill: ink,
      fontSize: 25,
      fontWeight: 'bold',
      fontFamily: 'sans-serif',
      align: 'center',
      wordWrap: true,
      wordWrapWidth: 166,
    },
  });
  label.anchor.set(0.5);
  image.anchor.set(0.5);
  card.addChild(backing, image, label, cost, amount);
  stage.addChild(ribbon, card, sparks);
  canvas.hidden = true;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let frameId = 0;
  let finish: (() => void) | undefined;
  let texture: Texture | undefined;
  let home: Pose;
  let pose: Pose;
  let cursor: Point;
  let snap: Point | undefined;
  let aim = false;
  let legal = false;
  let tilt = 0;

  function clear() {
    cancelAnimationFrame(frameId);
    canvas.hidden = true;
    image.texture = Texture.EMPTY;
    texture?.destroy(true);
    texture = undefined;
    ribbon.clear();
    sparks.clear();
    const done = finish;
    finish = undefined;
    done?.();
  }
  function draw(p: Pose, alpha = 1) {
    card.position.set(p.x, p.y);
    card.rotation = p.angle;
    card.scale.set(p.scale);
    card.alpha = alpha;
    renderer.render(stage);
  }
  function arrow(from: Point, to: Point) {
    const x = to.x - from.x,
      y = to.y - from.y;
    const length = Math.hypot(x, y);
    if (length < 76) return;
    const cx = (from.x + to.x) / 2 + y * 0.17;
    const cy = (from.y + to.y) / 2 - x * 0.17;
    const direction = Math.atan2(to.y - cy, to.x - cx);
    const dx = Math.cos(direction),
      dy = Math.sin(direction);
    const tipX = to.x - dx * 22,
      tipY = to.y - dy * 22;
    const fill = legal ? 0xffde63 : 0xff9d99;
    for (const [width, color] of [
      [14, ink],
      [8, fill],
    ] as const) {
      ribbon
        .moveTo(from.x, from.y)
        .quadraticCurveTo(cx, cy, tipX, tipY)
        .stroke({ color, width, cap: 'round' });
    }
    ribbon
      .poly([
        to.x,
        to.y,
        tipX - dx * 6 - dy * 15,
        tipY - dy * 6 + dx * 15,
        tipX - dx * 6 + dy * 15,
        tipY - dy * 6 - dx * 15,
      ])
      .fill(fill)
      .stroke({ color: ink, width: 4, join: 'round' });
  }
  function track() {
    // Keep the arrowhead clear of the card even when aiming at a nearby slot.
    const distance = Math.hypot(home.x - cursor.x, home.y - cursor.y);
    const fraction = aim ? Math.min(0.56, 1 - 160 / Math.max(160, distance)) : 1;
    pose = {
      x: snap?.x ?? mix(home.x, cursor.x, fraction),
      y: snap?.y ?? mix(home.y, cursor.y, fraction),
      angle: motion.matches || snap ? 0 : tilt,
      scale: snap ? 0.44 : aim ? 0.76 : 0.92,
    };
    ribbon.clear();
    if (aim) arrow(pose, cursor);
    draw(pose);
  }
  function follow() {
    track();
    tilt *= 0.76;
    frameId = !motion.matches && Math.abs(tilt) > 0.002 ? requestAnimationFrame(follow) : 0;
  }
  function move(point: Point, valid: boolean, slot?: Point) {
    tilt = Math.max(-0.15, Math.min(0.15, tilt + (point.x - cursor.x) * 0.0025));
    cursor = point;
    legal = valid;
    snap = slot;
    if (!frameId) frameId = requestAnimationFrame(follow);
  }
  function start(
    origin: Pose,
    img: HTMLImageElement | null,
    face: { title: string; price: number; cost: number },
    targeted: boolean,
  ) {
    clear();
    frameId = 0;
    home = pose = cursor = origin;
    aim = targeted;
    snap = undefined;
    tilt = 0;
    backing
      .clear()
      .roundRect(-92, -125, 194, 271, 15)
      .fill({ color: 0x221847, alpha: 0.26 })
      .roundRect(-99, -139, 198, 278, 15)
      .fill(0xfffcf6)
      .stroke({ color: ink, width: 3 });
    if (img?.naturalWidth) {
      texture = Texture.from(img, true);
      image.texture = texture;
      image.setSize(194, 274);
    }
    image.visible = !!texture;
    label.visible = !texture;
    cost.visible = !texture || face.price !== face.cost;
    amount.visible = cost.visible;
    if (cost.visible) {
      cost
        .clear()
        .circle(-76, -116, 21)
        .fill(face.price === face.cost ? 0x6652bb : 0x398c90)
        .stroke({ color: ink, width: 2 });
      amount.text = String(face.price);
    }
    if (!texture) {
      label.text = face.title;
      label.y = img ? 0 : 75;
      if (!img) {
        // The temporary compute card is drawn with HTML and has no source image.
        backing
          .roundRect(-96, -136, 192, 272, 13)
          .fill(0xfff3c1)
          .poly([10, -94, -50, -10, -5, -10, -18, 39, 49, -45, 6, -45, 22, -94])
          .fill(0xffdf48)
          .stroke({ color: ink, width: 6, join: 'round' });
      }
    }
    canvas.hidden = false;
  }
  function release(destination: Point | undefined, done: () => void) {
    cancelAnimationFrame(frameId);
    track();
    ribbon.clear();
    finish = done;
    if (motion.matches) {
      clear();
      return;
    }
    const to = destination ? { ...(snap ?? destination), angle: 0, scale: 0.14 } : home;
    const started = performance.now();
    function settle(now: number) {
      const t = Math.min(1, Math.max(0, (now - started) / (destination ? 245 : 285)));
      const k = destination ? 1 - (1 - t) ** 3 : 1 + (t - 1) ** 2 * (2.35 * (t - 1) + 1.35);
      sparks.clear();
      if (destination) {
        for (let i = 0; i < 9; i++) {
          const a = (i * 2 * Math.PI) / 9;
          const radius = 12 + k * (i % 2 ? 95 : 68);
          sparks
            .star(
              to.x + radius * Math.cos(a),
              to.y + radius * Math.sin(a),
              4,
              10 * (1 - t),
              undefined,
              a + t,
            )
            .fill({ color: i % 2 ? 0xffcd45 : 0xffffff, alpha: 1 - t });
        }
      }
      draw(
        {
          x: mix(pose.x, to.x, k),
          y: mix(pose.y, to.y, k),
          angle: mix(pose.angle, to.angle, k),
          scale: mix(pose.scale, to.scale, k),
        },
        destination ? 1 - t : 1,
      );
      if (t < 1) frameId = requestAnimationFrame(settle);
      else clear();
    }
    frameId = requestAnimationFrame(settle);
  }
  return {
    canvas,
    start,
    move,
    release,
    clear,
    destroy() {
      clear();
      stage.destroy({ children: true });
      renderer.destroy(true);
    },
  };
}
