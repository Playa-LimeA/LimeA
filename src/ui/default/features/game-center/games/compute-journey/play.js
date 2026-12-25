import * as T from 'three';
import { createAssembly } from './assembly.js';
import workshopTheme from './workshop.css?inline';
import { createLotStamps } from './lot-stamps.js';
import { createImprint } from './lot-imprint.js';
import { createLotColors, tintPawn } from './lot-colors.js';
import { roleColors } from './role-colors.ts';
import { createTickets } from './tickets.js';
import { createStepPath } from './step-path.js';
import { directory } from './directory.js';
import { cityTraffic } from './traffic.js';
import { createEffects } from './effects.js';
import { createScenery, releaseScenes, prepareImages } from './scenery.js';
import { optics } from './optics.js';
import layout from './board.html?raw';
import theme from './board.css?inline';
import journal from './journal.css?inline';
import chatTheme from './table-chat.css?inline';
import feedbackTheme from './table-feedback.css?inline';
import matchTheme from './match-table.css?inline';
import cardTheme from './card-table.css?inline';
import { createCardTable } from './card-table.js';

// The caller owns one lifetime, including asynchronous image decoding and GPU resources.
export async function mount(
  host,
  data,
  signal,
  manage,
  failed,
  trip,
  home,
  sound,
  soundEnabled,
  gameRequest,
) {
  const images = await prepareImages(data);
  if (signal.aborted) return;
  const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
  const board = host.ownerDocument.createElement('section');
  board.id = 'board';
  board.innerHTML = layout;
  const style = host.ownerDocument.createElement('style');
  style.textContent = data.images.wordmark ? theme + '\n' + journal : theme;
  const cardEdition = Boolean(data.companyCards);
  if (cardEdition) style.textContent += '\n' + cardTheme;
  if (data.match)
    style.textContent +=
      '\n' + matchTheme + '\n' + chatTheme + '\n' + feedbackTheme + '\n' + workshopTheme;
  root.replaceChildren(style, board);
  const $ = (id) => root.getElementById(id);
  const { images: media, bends, grades, city, stops, lighting } = data;
  const route = data.route.map((t) => ({ ...t })),
    lots = route.filter((t) => t.kind === 'lot');
  const effects = createEffects(),
    { spinUp, tickFan, calmCity } = effects;
  const assets = createScenery(data, images, effects);
  const { node, rebuild, staticLots, updateDetail } = assets;
  const scene = new T.Scene();
  scene.add(assets.root);
  const stamp = data.match && createLotStamps(scene, images, signal);
  const colors = data.match && createLotColors(assets.root, lots);
  function rebuildTile(t) {
    const block = staticLots.get(t.id);
    rebuild(block, t);
    if (colors && t.kind === 'lot') colors.paint(t, block, t.ownerName);
  }
  let renderer, post, observer, traffic, request, toastTimer;
  signal.addEventListener(
    'abort',
    () => {
      globalThis.cancelAnimationFrame(request);
      observer?.disconnect();

      clearTimeout(toastTimer);
      post?.dispose();
      releaseScenes(scene, ...(traffic ? [traffic.moving] : []));
      assets.dispose();
      renderer?.dispose();
      if (renderer && !renderer.getContext().isContextLost()) renderer.forceContextLoss();
      root.replaceChildren();
    },
    { once: true },
  );
  for (const n of root.querySelectorAll('[data-i]')) {
    const icon = new globalThis.Image();
    icon.src = media['icon-' + n.dataset.i];
    icon.alt = '';
    n.append(icon);
  }
  const scrapbook = Boolean(media.wordmark);
  $('symbol').src = media.chip ?? media.home;
  if (scrapbook) {
    for (const name of [
      'tape-mint',
      'tape-purple',
      'tape-rose',
      'stars',
      'car',
      'mini-paper',
      'book-guide',
      'icon-tower',
      'rays',
      'comet',
    ]) {
      board.style.setProperty('--' + name, 'url("' + media[name] + '")');
    }
    $('head').querySelector('strong').textContent = '硅谷街区';
    $('mini').querySelector('b').textContent = '硅谷路线';
    $('guide').querySelector('h2').textContent = 'V10.1 · 硅谷手账';
  }
  $('pack').onclick = $('head').onclick = () => {
    if ($('guide').open) $('guide').close();
    manage();
  };
  const canvas = $('scene');
  canvas.addEventListener(
    'webglcontextlost',
    (e) => {
      e.preventDefault();
      if (!signal.aborted) failed();
    },
    { signal },
  );
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: true });
  if (!gl) throw Error('No WebGL 2');
  renderer = new T.WebGLRenderer({ canvas, context: gl, antialias: true });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  post = optics(renderer);
  const { draw, render } = post;
  const camera = new T.PerspectiveCamera(25, 1, 0.1, 400);
  const sky = new T.HemisphereLight(lighting.sky, lighting.ground, 1.84);
  scene.add(sky);
  scene.background = new T.Color(lighting.sea);
  const sun = new T.DirectionalLight(lighting.sun, 1.99);
  sun.castShadow = true;
  sun.shadow.mapSize.set(3072, 3072);
  Object.assign(sun.shadow.camera, {
    left: -21,
    right: 21,
    top: 21,
    bottom: -21,
    near: 1,
    far: 90,
  });
  sun.shadow.bias = -0.00023;
  sun.shadow.normalBias = 0.009;
  sun.shadow.radius = 2.75;
  sun.position.set(0.5, 25, 21);
  sun.target.position.set(12, 0, 10);
  scene.add(sun, sun.target);
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n)),
    mix = (a, b, x) => a + (b - a) * x;
  const ease = (t) => t * t * (3 - 2 * t);
  let dirty = true;
  board.addEventListener(
    'bubblechange',
    () => {
      dirty = true;
    },
    { signal },
  );

  traffic = cityTraffic(data, assets);
  let paused = false,
    rate = 1;
  for (const t of route) if (staticLots.has(t.id)) rebuildTile(t);
  renderer.shadowMap.needsUpdate = true;
  const roster = directory(select, () => Boolean(motion), route, media, $);
  const labels = [];
  for (const t of route.filter((t) => t.brand)) {
    const el = host.ownerDocument.createElement('button');
    el.className = 'tag';
    el.setAttribute('aria-label', t.brand[2]);
    el.innerHTML =
      '<img draggable="false" src="' +
      media[t.brand[1] + '-精简'] +
      '" alt="' +
      t.brand[2] +
      '"><img class="tiny-logo" alt="" src="' +
      media[t.brand[1] + '-mark'] +
      '">';
    el.onclick = () => select(t);
    $('labels').append(el);
    labels.push({ el, pos: new T.Vector3(t.lx, 1.713, t.lz), t });
  }
  const tokens = [];
  for (const { name, col: originalColor, index: idx, g } of data.players) {
    const group = node(g);
    const role = data.match && roleColors(trip.names[tokens.length]);
    const col = role ? role.ink : originalColor;
    if (role) tintPawn(group, originalColor, col);
    scene.add(group);
    const p = { g: group, top: group.children.at(-1), col, name };
    p.g.position.set(route[idx].x, 0.28, route[idx].z);
    p.index = idx;
    const el = host.ownerDocument.createElement('div');
    p.el = el;
    el.textContent = name + ' 娘';
    el.className = 'badge';
    if (role) {
      el.style.background = role.paper;
      el.style.borderColor = col;
      el.style.color = '#302b49';
    } else if (!scrapbook) el.style.background = name === 'DeepSeek' ? '#2356aa' : col;
    $('labels').append(el);
    labels.push({ el, p });
    if (data.match && trip?.table?.talk) {
      const bubble = host.ownerDocument.createElement('div');
      bubble.className = 'tm-bubble';
      bubble.dataset.seat = String(tokens.length);
      bubble.hidden = true;
      bubble.setAttribute('aria-hidden', 'true');
      bubble.style.setProperty('--seat-color', col);
      $('labels').append(bubble);
      p.bubble = bubble;
    }
    tokens.push(p);
  }
  let hero = tokens[0];
  const mini = $('overview'),
    ctx = mini.getContext('2d');
  const selector = node(data.selector);
  selector.visible = false;
  scene.add(selector);
  const hits = new T.Group();
  hits.visible = false;
  scene.add(hits);
  const hitGeo = new T.BoxGeometry(1, 1, 1),
    hitMat = new T.MeshBasicMaterial({ color: 0xffffff });
  function hit(t, lot) {
    const obj = new T.Mesh(hitGeo, hitMat);
    obj.userData = { t, lot };
    obj.position.set(lot ? t.lx : t.x, 0.135, lot ? t.lz : t.z);
    obj.scale.set(0.988, 0.27, 0.988);
    if (lot) {
      t.hit = obj;
      adjust(t);
    }
    hits.add(obj);
  }
  function adjust(t) {
    const size = t.brand ? 1.54 : [0.21, 0.765, 1.042, 1.49][t.level];
    t.hit.scale.y = size;
    t.hit.position.y = size / 2;
    t.hit.updateMatrixWorld();
  }
  for (const t of route) {
    hit(t, false);
    if (staticLots.has(t.id)) hit(t, true);
  }
  hits.updateMatrixWorld();
  const crossroads = data.crossroads.map((o) => ({
    ...o,
    signal: traffic.world.lights.find((l) => l.id === o.id),
  }));
  let intersection = -1;
  function liveLights() {
    const place = crossroads[intersection];
    if (!place) return;
    for (let i = 0; i < 2; i++) {
      const e = $(i ? 'sidelight' : 'mainlight'),
        phase = place.signal.status[i];
      if (e.dataset.status !== phase) {
        e.dataset.status = phase;
        e.setAttribute(
          'aria-label',
          (i ? place.arm : '主路') + { green: '绿灯', amber: '黄灯', red: '红灯' }[phase],
        );
      }
    }
  }
  function junction() {
    follow = false;
    streetIndex = -1;
    intersection = (intersection + 1) % crossroads.length;
    Object.assign(goal, crossroads[intersection]);
    closeInfo();
    notice('');
    controls();
  }
  let streetIndex = -1;
  const cam = { focus: 0, ...(crossroads[intersection] ?? stops[streetIndex] ?? city) },
    goal = { ...cam };
  let follow = false,
    selected = null,
    motion = null,
    width = 0,
    height = 0;
  const original = lots.map((t) => t.level);
  const ray = new T.Raycaster();
  const centerPlane = new T.Plane(new T.Vector3(0, 1, 0), -0.252);
  const pointer = new T.Vector2();
  function point(x, y) {
    pointer.set((2 * x) / width - 1, 1 - (2 * y) / height);
    ray.setFromCamera(pointer, camera);
    return ray.ray.intersectPlane(centerPlane, new T.Vector3());
  }
  function clipGoal() {
    goal.x = clamp(goal.x, -6.35, 29.35);
    goal.z = clamp(goal.z, -6.25, 24.3);
  }
  function focusHero() {
    const pos = hero.g.position;
    // Let the initial wide view converge on the pawn without a backwards camera jerk.
    const lead =
      motion?.walking && motion.from === 0
        ? 1 - clamp((pos.x - route[0].x) / motion.count, 0, 1)
        : Number(hero.index === 0 && !motion?.walking);
    goal.x = pos.x + mix(0.38, 2.04, lead);
    goal.z = pos.z - mix(0.39, 0.49, lead);
  }
  function controls() {
    $('companies').setAttribute('aria-pressed', !!selected?.company);
    $('bird').setAttribute('aria-pressed', goal.zoom > 0.985 && !follow && !goal.city);
    $('follow').setAttribute('aria-pressed', follow);
    $('street').setAttribute('aria-pressed', !!goal.street && intersection < 0);
    $('crossing').setAttribute('aria-pressed', intersection >= 0);
    $('crossing').title =
      '下一站 · ' + crossroads[(intersection + 1) % crossroads.length].signal.title + '  (T)';
    $('signals').hidden = intersection < 0;
    if (intersection >= 0) {
      $('arm').textContent = crossroads[intersection].arm;
      liveLights();
    }
    $('street').title = '下一站 · ' + stops[(streetIndex + 1) % stops.length].name + '  (V)';
    $('city').setAttribute('aria-pressed', !!goal.city);
    $('mini').hidden = goal.zoom > 0.985 && !follow;
    board.classList.toggle('overview', goal.zoom > 0.985 && !follow);
    $('plus').disabled = goal.zoom <= -0.465;
    $('minus').disabled = goal.zoom >= 0.999;
    dirty = true;
  }
  function zoomTo(v) {
    const old = goal.zoom;
    goal.city = 0;
    goal.zoom = clamp(v, -0.47, 1);
    if (goal.zoom > 0.97) {
      intersection = -1;
      goal.zoom = 1;
      goal.street = 0;
      follow = false;
      goal.x = 12;
      goal.z = 10;
      closeInfo();
      notice('');
    } else if (old >= 0.98) {
      goal.x = hero.g.position.x;
      goal.z = hero.g.position.z;
      follow = true;
      focusHero();
    }
    controls();
  }
  function near() {
    intersection = -1;
    follow = true;
    goal.city = 0;
    goal.zoom = 0;
    goal.street = 0;
    focusHero();
    closeInfo();
    controls();
  }
  function overview() {
    zoomTo(1);
  }
  function panorama() {
    intersection = -1;
    follow = false;
    streetIndex = -1;
    Object.assign(goal, city);
    closeInfo();
    notice('');
    controls();
  }
  function streetView() {
    intersection = -1;
    follow = false;
    streetIndex = (streetIndex + 1) % stops.length;
    Object.assign(goal, stops[streetIndex]);
    closeInfo();
    notice('');
    controls();
  }
  function flyTo(x, z, zoom = 0) {
    intersection = -1;
    follow = false;
    Object.assign(goal, { x, z, zoom, street: 0, city: 0 });
    clipGoal();
    controls();
  }
  let site = null;
  function buildSite({ id, level, kind }, closeUp) {
    const tile = route[id];
    const assembly = createAssembly(staticLots.get(id), level);
    const fresh = kind === 'build';
    // On side streets the next tower stands between the usual camera and
    // the rack. Approach from the empty walking lane of this very plot.
    const side = fresh ? Math.sign(tile.x - tile.lx) : 0;
    let imprint = fresh && createImprint(tile, colors.spread);
    function refresh() {
      renderer.shadowMap.needsUpdate = true;
      dirty = true;
    }
    return {
      frame(cue) {
        const { t } = cue;
        if (imprint) {
          if (cue.imprint) imprint.frame(cue);
          else {
            imprint.finish();
            imprint = null;
          }
        }
        assembly.frame(cue.assembly);
        const focus =
          ease(clamp(t / (fresh ? 0.14 : 0.22), 0, 1)) *
          ease(clamp((1 - t) / (fresh && !side ? 0.1 : 0.15), 0, 1));
        // Look down on the print first. Keep it in the lower third as the
        // camera rises to show the rack, clear of the workshop ticket.
        const ground = fresh ? 1 - ease(clamp((t - 0.39) / 0.2, 0, 1)) : 0;
        const aim = fresh ? mix(0.22, 1, ground) : 0;
        site = {
          tile,
          weight: closeUp ? focus : 0,
          hide: fresh ? focus : 0,
          x: mix(tile.lx, tile.x, aim),
          z: mix(tile.lz, tile.z, aim) - 0.045 * ground,
          y: fresh ? mix(0.49, 0.43, ground) : 0.36 + level * 0.15,
          tilt: mix(side ? 42 : 34, 56, ground),
          yaw: side ? side * mix(68, 13, ground) : undefined,
          view: fresh ? mix(side ? 3.18 : 2.94, 1.94, ground) : 2.22 + level * 0.24,
          showFlag: !fresh || cue.phase === 4,
        };
        refresh();
      },
      finish() {
        if (imprint) imprint.finish();
        assembly.finish();
        site = null;
        refresh();
      },
    };
  }
  function frame() {
    const zoom = site ? mix(cam.zoom, 0, site.weight) : cam.zoom;
    const r = clamp(zoom, 0, 1),
      u = ease(r),
      focus = cam.focus ?? 0;
    calmCity(ease(clamp((r - 0.31) / 0.69, 0, 1)) * (1 - 0.91 * cam.city));
    const start = mix(
      Math.max(4.98, (camera.aspect < 0.8 ? 6.49 : 6.91) / camera.aspect),
      Math.max(5.86, 8.26 / camera.aspect),
      cam.street,
    );
    const normalView =
      start *
      Math.pow(
        mix(Math.max(28.5, 32 / camera.aspect), Math.max(32.74, 42.3 / camera.aspect), cam.city) /
          start,
        zoom,
      );
    const weight = site?.weight ?? 0;
    let view = normalView;
    if (site) {
      const distance = Math.hypot(site.tile.lx - cam.x, site.tile.lz - cam.z);
      // Pull back gently for a remote upgrade instead of crossing town at roof level.
      const arc = clamp((distance - 2) * 0.56, 0, 14) * Math.sin(Math.PI * weight);
      view = mix(normalView, Math.max(site.view, 2.5 / camera.aspect), weight) + arc;
    }
    const pitch = mix(42 + cam.street * 4 + focus * 13, 88 - 36 * cam.city, u);
    const heading = mix(20 - cam.street * 8 - focus * 8, 12 * cam.city, u);
    const tilt = T.MathUtils.degToRad(mix(pitch, site?.tilt ?? pitch, weight));
    const yaw = T.MathUtils.degToRad(mix(heading, site?.yaw ?? heading, weight));
    // A mild street perspective becomes near-orthographic as the entire loop fits.
    camera.fov = mix(26, 8 + 6 * cam.city, u);
    const dist = view / (2 * Math.tan((camera.fov * Math.PI) / 360)),
      l = dist * Math.cos(tilt);
    camera.near = dist * 0.05;
    camera.far = dist + 120;
    camera.updateProjectionMatrix();
    if (updateDetail(r)) renderer.shadowMap.needsUpdate = true;
    const local = r < 0.25;
    const targetX = site ? mix(cam.x, site.x, weight) : cam.x;
    const targetZ = site ? mix(cam.z, site.z, weight) : cam.z;
    const targetY = site ? mix(0.253, site.y, weight) : 0.253;
    const sx = local ? Math.round(targetX / 6) * 6 : 12,
      sz = local ? Math.round(targetZ / 6) * 6 : 9;
    const shadowKey = [local, sx, sz].join(',');
    if (shadowKey !== sun.userData.key) {
      sun.userData.key = shadowKey;
      const range = local ? 12 : 27;
      Object.assign(sun.shadow.camera, { left: -range, right: range, top: range, bottom: -range });
      sun.shadow.camera.updateProjectionMatrix();
      sun.shadow.normalBias = local ? 0.005 : 0.012;
      sun.shadow.radius = local ? 4 : 2.75;
      const x = sx,
        z = sz;
      sun.position.set(x - 12, 25, z + 12);
      sun.target.position.set(x, 0, z);
      renderer.shadowMap.needsUpdate = true;
    }
    const center = ease(clamp((r - 0.59) / 0.41, 0, 1)),
      cx = mix(targetX, 12 - 0.61 * cam.city, center),
      cz = mix(targetZ, 10 - 1.087 * cam.city, center);
    camera.position.set(
      cx + l * Math.sin(yaw),
      targetY + dist * Math.sin(tilt),
      cz + l * Math.cos(yaw),
    );
    camera.lookAt(cx, targetY, cz);
    camera.updateMatrixWorld();
    $('labels').classList.toggle('far', r > 0.71);
    const compact = height / view < 21 || (width < 690 && r > 0.4);
    $('labels').classList.toggle('compact', compact);
    for (let p of tokens) {
      p.top.quaternion.copy(camera.quaternion);
      const here = route[p.index],
        parked = staticLots.has(p.index) && (!motion?.walking || p !== hero);
      const sc = mix(parked ? 0.68 : 0.896, 1.05, u);
      const double = tokens.filter((o) => o.index === p.index && (!motion?.walking || o !== hero));
      if (!motion?.walking || p !== hero) {
        const i = double.indexOf(p),
          grid = double.length > 2;
        p.g.position.set(
          here.x + (double.length > 1 ? ((i % 2) - 0.5) * 0.46 : 0),
          0.28,
          here.z + (parked ? 0.153 : 0) * (1 - u) + (grid ? (i > 1 ? -0.28 : 0.24) : 0),
        );
      }
      const hide = site?.tile === here ? Math.max(weight, site.hide) : weight;
      p.g.visible = hide < 0.99;
      p.g.scale.setScalar(
        (double.length > 2 ? sc * 0.46 : double.length > 1 ? sc * 0.71 : sc) * (1 - hide * 0.99),
      );
      p.top.position.y = mix(0.728, 0.814, u);
      p.top.position.z = u * 0.022;
    }

    for (const a of labels) {
      if (a.p && a.p !== hero && data.match && a.el.textContent !== a.p.name + ' 娘')
        a.el.textContent = a.p.name + ' 娘';
      if (a.p === hero) {
        const label = hero.name + (hero.index === 0 && !motion?.walking ? ' 娘 · 起点' : ' 娘');
        if (a.el.textContent !== label) a.el.textContent = label;
      }
      const p = (
        a.pos
          ? a.pos.clone()
          : a.p.g.position.clone().add(new T.Vector3(0, 1.54 * a.p.g.scale.x, 0))
      ).project(camera);
      let x = ((p.x + 1) * width) / 2,
        y = ((1 - p.y) * height) / 2;
      const gutter = a.t ? (compact ? 13 : 39) : 33;
      const show =
        !(a.t && focus > 0.6) && x > gutter && y > 27 && x < width - gutter && y < height + 12;
      if (show && width < 650) {
        const pad = a.t && compact ? 14 : Math.max(32, a.el.offsetWidth / 2 + 4);
        x = clamp(x, pad, width - pad);
      }
      a.el.hidden =
        !show ||
        Boolean(
          a.p &&
          (route[a.p.index].brand ||
            (staticLots.has(a.p.index) && !motion?.walking) ||
            tokens.some((o) => o !== a.p && o.index === a.p.index)),
        );
      const bubble = a.p?.bubble;
      if (bubble?.dataset.live) {
        // Three or four pawns can share a tile in two rows. Clear the back row too.
        let top = y;
        for (const other of tokens) {
          if (
            other === a.p ||
            other.index !== a.p.index ||
            (motion?.walking && (other === hero || a.p === hero))
          )
            continue;
          const head = other.g.position.clone();
          head.y += 1.54 * other.g.scale.x;
          top = Math.min(top, ((1 - head.project(camera).y) * height) / 2);
        }
        bubble.hidden = !show || top < 135 || r > 0.76;
        if (!bubble.hidden) {
          a.el.hidden = true;
          const pad = bubble.offsetWidth / 2 + 8;
          const center = clamp(x, pad, width - pad);
          bubble.style.setProperty('--tip', x - center + 'px');
          bubble.style.transform =
            'translate(' +
            center.toFixed(1) +
            'px,' +
            (top - 12).toFixed(1) +
            'px) translate(-50%,-100%)';
        }
      }
      if (!show) continue;
      const dy = a.t ? mix(6, 7, u) : 2;
      if (a.t && width < 620 && r > 0.6) {
        y -= 1;
      }
      if (a.t) {
        const close = height / view > 97 && r < 0.38;
        a.el.classList.toggle('mounted', close);
        if (close) {
          const s = new T.Vector3(a.t.lx, 0.76, a.t.lz + 0.411).project(camera);
          x = ((s.x + 1) * width) / 2;
          y = ((1 - s.y) * height) / 2 + 20;
        }
      }
      a.el.style.transform =
        'translate(' + x.toFixed(2) + 'px,' + (y - dy).toFixed(2) + 'px) translate(-50%,-100%)';
    }
    if (data.match)
      for (const t of lots) {
        if (!t.marker || !t.ownerName) continue;
        const point = new T.Vector3(t.lx, 0.5 + t.level * 0.45, t.lz).project(camera);
        t.marker.hidden = r > 0.63 || point.z > 1 || (site?.tile === t && !site.showFlag);
        t.marker.style.transform =
          'translate(-50%,-100%) translate(' +
          ((point.x + 1) * width) / 2 +
          'px,' +
          ((1 - point.y) * height) / 2 +
          'px)';
      }
    const fee = $('nodeFee');
    if (fee) {
      const tile = route[fee.dataset.tile];
      const point = new T.Vector3(tile.x, 1.48, tile.z).project(camera);
      const x = clamp(((point.x + 1) * width) / 2, 166, width - 166);
      const y = clamp(((1 - point.y) * height) / 2, 198, height - 125);
      fee.style.transform = 'translate(-50%, -100%) translate(' + x + 'px,' + y + 'px)';
    }
    const closest = route.reduce(
      (a, t) =>
        Math.hypot(t.x - cam.x, t.z - cam.z) < Math.hypot(a.x - cam.x, a.z - cam.z) ? t : a,
      route[0],
    );
    const locationName =
      r > 0.78
        ? cam.city > 0.5
          ? '硅谷 · 五大街区'
          : '硅谷 · 88 格全图'
        : '硅谷 · ' +
          (intersection >= 0
            ? crossroads[intersection].signal.title
            : goal.street && stops[streetIndex]
              ? stops[streetIndex].name
              : (follow ? route[hero.index] : closest).district);
    $('place').textContent = scrapbook ? locationName.replace('硅谷 · ', '') : locationName;
    if (!$('mini').hidden) paintMini();
    render(scene, camera, dist, view, 1 - ease(clamp((r - 0.05) / 0.36, 0, 1)), traffic.moving);
  }
  function paintMini() {
    const X = (x) => 24 + x * 12,
      Z = (z) => 18 + z * 12;
    ctx.clearRect(0, 0, 336, 276);
    ctx.save();
    const dots = [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ].map(([x, y]) => point(x, y));
    ctx.beginPath();
    dots.forEach((p) => ctx.lineTo(X(p.x), Z(p.z)));
    ctx.closePath();
    ctx.fillStyle = '#36a6c424';
    ctx.fill();
    ctx.strokeStyle = '#5ab7c7';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [x, z] of bends) ctx.lineTo(X(x), Z(z));
    ctx.closePath();
    ctx.lineWidth = 12;
    ctx.strokeStyle = scrapbook ? '#454063' : '#224556';
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#fff7cf';
    ctx.stroke();
    if (data.match) {
      for (const t of lots) {
        if (!t.ownerName) continue;
        ctx.fillStyle = roleColors(t.ownerName).ink;
        ctx.fillRect(X(t.x) - 4.5, Z(t.z) - 4, 9, 8);
      }
    }
    for (const t of route.filter((t) => t.brand)) {
      ctx.beginPath();
      ctx.arc(X(t.x), Z(t.z), 7.3, 0, Math.PI * 2);
      ctx.fillStyle = t.brand[5];
      ctx.fill();
      ctx.strokeStyle = 'white';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    for (const p of tokens) {
      ctx.beginPath();
      ctx.arc(X(p.g.position.x), Z(p.g.position.z), p === hero ? 13 : 8, 0, Math.PI * 2);
      ctx.fillStyle = p.col;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'white';
      ctx.stroke();
    }
    if (scrapbook) {
      const x = X(hero.g.position.x),
        y = Z(hero.g.position.z);
      ctx.translate(x, y);
      if (y < 35) ctx.scale(1, -1);
      ctx.lineWidth = 3.8;
      ctx.strokeStyle = '#393359';
      ctx.fillStyle = '#ff837e';
      ctx.beginPath();
      ctx.moveTo(0, 3);
      ctx.bezierCurveTo(-39, -40, 39, -40, 0, 3);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -17, 5.2, 0, 2 * Math.PI);
      ctx.fillStyle = '#fff9e9';
      ctx.fill();
    }
    ctx.restore();
  }
  function resize() {
    width = Math.max(1, board.clientWidth);
    height = Math.max(1, board.clientHeight);
    camera.aspect = width / height;
    renderer.setSize(width, height, false);
    if (follow) focusHero();
    dirty = true;
  }
  function notice(text, ms = 2450) {
    clearTimeout(toastTimer);
    $('notice').textContent = text;
    if (ms) toastTimer = setTimeout(() => ($('notice').textContent = ''), ms);
  }
  function closeInfo() {
    $('detail').hidden = true;
    selector.visible = false;
    selected = null;
    goal.focus = 0;
    dirty = true;
    $('companies').setAttribute('aria-pressed', 'false');
  }
  function select(t) {
    if (motion) return;
    if (!staticLots.has(t.id)) {
      const name = {
        start: '起点',
        turn: '转弯',
        power: '电力补给',
        fund: cardEdition ? '补给' : '融资',
        speed: '加速',
        luck: '随机事件',
      };
      closeInfo();
      notice('第 ' + (t.id + 1) + ' 格 · ' + name[t.kind]);
      flyTo(t.x, t.z - 0.48, 0.072);
      return;
    }
    if (t.level || t.brand) spinUp();
    notice('');
    selected = t;
    goal.focus = t.brand ? 1 : 0;
    selector.visible = true;
    selector.position.set(t.lx, 0.191, t.lz);
    if (t.brand) {
      const small = width < 700;
      flyTo(t.lx + (small ? 0 : 0.275), t.lz + (small ? 0.913 : -0.391), small ? -0.429 : -0.366);
    } else flyTo(t.lx, t.lz + (width < 660 ? 1.03 : -0.334), -0.259);
    $('detail').hidden = false;
    info();
  }
  function info() {
    const t = selected;
    const head = '<header>' + t.district + ' · 第 ' + (t.id + 1) + ' 格</header>';
    const content = $('details');
    if (t.brand) {
      roster.render(t, head);
      table?.detail(t, content);
      return;
    }
    let lvl = t.level;
    content.innerHTML =
      head +
      '<h2>' +
      grades[lvl] +
      '</h2><p>' +
      (lvl
        ? '建筑等级 ' + lvl + ' / 3 · 前方格子保留给棋子。'
        : '这块地可以建一座机房。棋子停在临街的一侧。') +
      '</p><div class="row">' +
      (lvl
        ? '<button class="btn ghost" id="down">' + (lvl === 1 ? '拆除' : '降级') + '</button>'
        : '') +
      (lvl < 3
        ? '<button class="btn" id="up">' +
          ['建造计算机房', '扩建数据中心', '升级智算大厦'][lvl] +
          '</button>'
        : '<button class="btn" id="done">完成</button>') +
      '</div>';
    table?.detail(t, content);
    if ($('up')) $('up').onclick = () => change(t, 1);
    if ($('down')) $('down').onclick = () => change(t, -1);
    if ($('done')) $('done').onclick = closeInfo;
  }
  function change(t, d) {
    t.level = clamp(t.level + d, 0, 3);
    if (t.level) spinUp();
    rebuildTile(t);
    adjust(t);
    info();
    renderer.shadowMap.needsUpdate = true;
    dirty = true;
  }

  const tickets = createTickets($('tokenStage'), skipDraw, media, data.confetti);
  const steps = createStepPath(scene, data, node);
  const drawButton = $('roll');
  function syncSession(s) {
    if (s.players) hero = tokens[s.active];
    (s.players ?? [s.me, ...s.bots]).forEach((player, i) => {
      const token = tokens[i];
      if (token.name !== player.name) {
        const texture = token.top.children.at(-1).material.map;
        texture.image = images.get(player.name);
        texture.needsUpdate = true;
        token.name = player.name;
        token.el.textContent = player.name + ' 娘';
      }
      if (token.index !== player.pos) {
        token.index = player.pos;
        token.g.position.set(route[player.pos].x, 0.28, route[player.pos].z);
        if (token === hero && follow) focusHero();
      }
    });
    for (const lot of s.lots) {
      const t = route[lot.id];
      const ownerName = lot.owner?.name;
      if (t.ownerName === ownerName && t.level === lot.level) continue;
      t.ownerName = ownerName;
      if (data.match) {
        const i = s.players.indexOf(lot.owner);
        t.print = stamp(t, lot.owner, tokens[i]?.col);
        if (i >= 0 && !t.marker) {
          t.marker = host.ownerDocument.createElement('span');
          t.marker.className = 'lot-flag';
          $('labels').append(t.marker);
        }
        if (t.marker) {
          t.marker.hidden = i < 0;
          if (i >= 0) {
            t.marker.style.setProperty('--owner', tokens[i].col);
            t.marker.textContent = (i === 0 ? '我' : lot.owner.name) + ' · ' + lot.level;
          }
        }
      }
      t.level = lot.level;
      rebuildTile(t);
      adjust(t);
      renderer.shadowMap.needsUpdate = true;
    }
    dirty = true;
  }
  const table = cardEdition
    ? createCardTable({
        $,
        board,
        media,
        route,
        match: data.match,
        trip,
        home,
        sound,
        soundEnabled,
        signal,
        gameRequest,
        overview,
        manage,
        move: beginMove,
        sync: syncSession,
        buildSite,
        near,
        notice,
        restart,
      })
    : null;
  function destination(a) {
    const what = {
      start: '起点',
      turn: '转弯',
      power: '电力补给',
      fund: cardEdition ? '补给' : '融资',
      speed: '加速',
      luck: '随机事件',
      lot: grades[a.level],
      company: a.brand?.[2],
    };
    return what[a.kind];
  }
  function tileAddress(tile) {
    return '第 ' + (tile.id + 1) + ' 格 · ' + destination(tile);
  }
  function roll() {
    if (motion) return;

    if (table) {
      table.start();
      return;
    }
    near();
    beginMove({ count: 1 + Math.floor(Math.random() * 6), from: hero.index });
  }
  function beginMove({ count: distance, from, extra, cpu = false, rate = 1 }) {
    const direction = Math.sign(distance),
      count = Math.abs(distance);
    const showTicket = !extra && count <= 6 && !cpu;
    const calm = globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
    motion = {
      count,
      from,
      elapsed: 0,
      calm,
      walking: false,
      direction,
      rate,
      cpu,
      duration: showTicket ? (calm ? 930 : tickets.finish) : 0,
    };
    drawButton.disabled = true;
    drawButton.lastElementChild.textContent = '抽取中…';
    const goalTile = route[(from + distance + route.length) % route.length];
    steps.lay(route, from, count, direction);
    if (showTicket) {
      tickets.open(tileAddress(goalTile));
      tickets.paint(0, count - 1, calm);
      if (data.match) sound(calm ? 'turn' : 'fan');
    }
    if (table) $('help').disabled = true;
    notice('', 0);
  }
  function skipDraw() {
    if (motion && !motion.walking) {
      motion.elapsed = motion.duration;
      advance(0);
      dirty = true;
    }
  }
  function clearMove() {
    tickets.hide();
    steps.clear();
    motion = null;
    if (table) $('help').disabled = false;
    drawButton.disabled = false;
    drawButton.lastElementChild.textContent = '抽 Token';
  }
  function advance(dt) {
    motion.elapsed += dt * motion.rate;
    const { count, from, elapsed, calm, duration, direction } = motion;
    if (elapsed < duration) {
      if (data.match && !calm) {
        if (elapsed >= tickets.reveal && !motion.revealed) {
          motion.revealed = true;
          sound('turn');
        } else if (elapsed >= tickets.flip && !motion.flipped && !motion.revealed) {
          motion.flipped = true;
          sound('flip');
        }
      }
      tickets.paint(elapsed, count - 1, calm);
      if (!calm && elapsed > tickets.leave) steps.lightUp(count, 0, elapsed - tickets.leave, false);
      return;
    }
    if (!motion.walking) {
      motion.walking = true;
      tickets.hide();
      drawButton.lastElementChild.textContent = (direction > 0 ? '前进 ' : '后退 ') + count + ' 格';
      notice(
        '本次落点 · ' +
          destination(route[(from + count * direction + route.length) % route.length]),
        0,
      );
    }
    const age = elapsed - duration;
    const progress =
      motion.cpu && !calm
        ? clamp(age / 150, 0, count)
        : calm
          ? age > 300
            ? count
            : 0
          : clamp((age - 175) / 352, 0, count);
    const k = Math.floor(progress),
      u = progress - k;
    const a = route[(from + k * direction + route.length) % route.length],
      b = route[(a.id + direction + route.length) % route.length];
    steps.lightUp(count, progress, age + duration - tickets.leave, calm);
    if (data.match && k > 0 && motion.lastStep !== k && !motion.cpu) {
      motion.lastStep = k;
      if (a.id === 0 && direction > 0) sound('tokens');
      else if (k < count && !calm) sound('step');
      else if (k === count && ['fund', 'power', 'luck'].includes(a.kind)) sound('bonus');
      else if (k === count && a.kind === 'lot' && (!a.ownerName || a.ownerName === hero.name))
        sound('base');
    }
    hero.index = a.id;
    hero.g.position.set(
      mix(a.x, b.x, ease(u)),
      0.28 + Math.sin(Math.PI * u) * 0.34,
      mix(a.z, b.z, ease(u)),
    );
    if (follow && progress > 0) focusHero();
    if (progress >= count) {
      clearMove();
      if (follow) focusHero();
      if (table) table.arrive();
      else notice(tileAddress(a) + ' · ' + a.district);
    }
  }
  const pointers = new Map();
  let dist0 = 0,
    moved = false,
    base = null,
    first = null;
  function fingers() {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  canvas.onpointerdown = (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    const xy = {
      x: e.clientX - canvas.getBoundingClientRect().left,
      y: e.clientY - canvas.getBoundingClientRect().top,
    };
    pointers.set(e.pointerId, xy);
    if (pointers.size === 1) {
      moved = false;
      first = xy;
      base = point(xy.x, xy.y);
    } else {
      moved = true;
      dist0 = fingers();
    }
  };
  canvas.onpointermove = (e) => {
    if (!pointers.has(e.pointerId)) return;
    const x = e.clientX - canvas.getBoundingClientRect().left,
      y = e.clientY - canvas.getBoundingClientRect().top;
    pointers.set(e.pointerId, { x, y });
    if (pointers.size > 1) {
      const len = fingers();
      if (len > 5 && dist0 > 5) zoomTo(goal.zoom - Math.log(len / dist0) * 0.77);
      dist0 = len;
      return;
    }
    if (!moved && Math.hypot(x - first.x, y - first.y) < 5) return;
    if (!moved) {
      moved = true;
      canvas.classList.add('drag');
      follow = false;
      closeInfo();
    }
    if (!base || cam.zoom > 0.978) return;
    const next = point(x, y);
    if (goal.street) {
      streetIndex = -1;
      intersection = -1;
    }
    goal.x = cam.x + base.x - next.x;
    goal.z = cam.z + base.z - next.z;
    clipGoal();
    cam.x = goal.x;
    cam.z = goal.z;
    controls();
    frame();
  };
  canvas.onpointerup = (e) => {
    if (!moved && pointers.size === 1) {
      point(
        e.clientX - canvas.getBoundingClientRect().left,
        e.clientY - canvas.getBoundingClientRect().top,
      );
      const hit = ray.intersectObjects(hits.children, false)[0];
      if (hit) select(hit.object.userData.t);
      else {
        closeInfo();
        if (goal.zoom > 0.86) {
          const p = point(
            e.clientX - canvas.getBoundingClientRect().left,
            e.clientY - canvas.getBoundingClientRect().top,
          );
          flyTo(p.x, p.z, 0.08);
        }
      }
    }
    pointers.delete(e.pointerId);
    base = null;
    canvas.classList.remove('drag');
  };
  canvas.onpointercancel = () => {
    pointers.clear();
    base = null;
    canvas.classList.remove('drag');
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    if (!e.deltaY) return;
    const delta = e.deltaMode ? e.deltaY * 34 : e.deltaY;
    if (goal.zoom > 0.98 && delta < 0) {
      const p = point(
        e.clientX - canvas.getBoundingClientRect().left,
        e.clientY - canvas.getBoundingClientRect().top,
      );
      flyTo(p.x, p.z, 0.833);
    } else zoomTo(goal.zoom + clamp(delta * 0.00165, -0.225, 0.225));
  };
  mini.onclick = (e) => {
    const rect = mini.getBoundingClientRect();
    const x = (((e.clientX - rect.left) / rect.width) * 336 - 24) / 12,
      z = (((e.clientY - rect.top) / rect.height) * 276 - 18) / 12;
    closeInfo();
    flyTo(x, z, 0.114);
  };
  $('plus').onclick = () => zoomTo(goal.zoom - 0.195);
  $('minus').onclick = () => zoomTo(goal.zoom + 0.195);
  $('crossing').onclick = junction;
  $('pause').onclick = () => {
    paused = !paused;
    $('pause').querySelector('img').src = media[paused ? 'icon-go' : 'icon-pause'];
    const label = paused ? '继续车流' : '暂停车流';
    $('pause').title = label + ' (P)';
    $('pause').setAttribute('aria-label', label);
  };
  $('speed').onclick = () => {
    rate = rate === 1 ? 2 : rate === 2 ? 0.5 : 1;
    $('speed').textContent = rate + '×';
  };
  $('city').onclick = panorama;
  $('bird').onclick = overview;
  $('street').onclick = streetView;
  $('locate').onclick = $('follow').onclick = near;
  $('roll').onclick = roll;
  $('detail').querySelector('.x').onclick = closeInfo;
  $('help').onclick = () => $('guide').showModal();
  $('guide').querySelector('.x').onclick = () => $('guide').close();
  $('reset').onclick = () => restart();
  function restart(name) {
    if (motion) clearMove();
    hero.index = 0;
    hero.g.position.set(route[0].x, 0.28, route[0].z);
    lots.forEach((t, i) => {
      t.ownerName = undefined;
      if (stamp) t.print = stamp(t, null);
      if (t.marker) t.marker.hidden = true;
      if (t.level !== original[i]) {
        t.level = original[i];
        rebuildTile(t);
        adjust(t);
      }
    });
    renderer.shadowMap.needsUpdate = true;
    table?.reset(name);
    $('guide').close();
    near();
    notice('已还原街区');
  }
  globalThis.addEventListener(
    'keydown',
    (e) => {
      if (e.defaultPrevented || host.parentElement?.inert) return;
      if (root.activeElement?.id === 'tableInput') {
        if (e.key === 'Escape') {
          e.preventDefault();
          root.activeElement.blur();
        }
        return;
      }
      const modal = root.querySelector('dialog[open]');
      if (modal) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (e.repeat) return;
          if (modal.id === 'cardTable') table.escape();
          else modal.close();
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape' && selected) {
        e.preventDefault();
        closeInfo();
        return;
      }
      if (motion && !motion.walking) {
        if (e.key === 'Escape') {
          e.preventDefault();
          skipDraw();
        }
        return;
      }
      if (e.key === 'Escape' && table?.menu && !motion) {
        e.preventDefault();
        table.menu();
        return;
      }
      if (e.key.toLowerCase() === 'r') {
        if (!e.repeat) roll();
        return;
      }
      if (e.key.toLowerCase() === 'b') {
        roster.show();
        return;
      }
      if (selected?.brand && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        roster.shift(selected, e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        near();
      }
      if (e.key.toLowerCase() === 't') junction();
      if (e.key.toLowerCase() === 'p') $('pause').click();
      if (e.key.toLowerCase() === 'c') panorama();
      if (e.key.toLowerCase() === 'm') goal.zoom > 0.92 && !goal.city ? near() : overview();
      if (e.key.toLowerCase() === 'v') streetView();
      if (e.key === '=' || e.key === '+') zoomTo(goal.zoom - 0.195);
      if (e.key === '-') zoomTo(goal.zoom + 0.195);
    },
    { signal, capture: true },
  );
  let then = performance.now(),
    fanTime = 0;
  function loop(now) {
    if (signal.aborted || !host.isConnected || host.ownerDocument.hidden) return;
    try {
      const tickTime = Math.max(0, Math.min(360, now - then)),
        elapsed = Math.min(140, tickTime),
        dt = Math.min(70, elapsed);
      then = now;
      if (host.parentElement.inert) {
        request = globalThis.requestAnimationFrame(loop);
        return;
      }
      const active = !paused && !host.ownerDocument.hidden;
      if (active) {
        traffic.step(0.001 * elapsed * rate);
        liveLights();
      }
      if (!motion) table?.tick?.(tickTime);
      if (motion && !host.ownerDocument.hidden && !board.querySelector('dialog[open] .mt-menu')) {
        advance(elapsed);
        dirty = true;
      }
      if (now - fanTime >= 30 && tickFan(now)) {
        fanTime = now;
        dirty = true;
      }
      for (const key of ['x', 'z', 'zoom', 'street', 'city', 'focus']) {
        if (cam[key] !== goal[key]) {
          cam[key] = mix(cam[key], goal[key], 1 - Math.exp(-dt * (motion ? 0.013 : 0.009)));
          if (Math.abs(cam[key] - goal[key]) < 0.001) cam[key] = goal[key];
          dirty = true;
        }
      }
      if (dirty) {
        dirty = false;
        frame();
      } else if (active) draw(traffic.moving, camera);
      request = globalThis.requestAnimationFrame(loop);
    } catch (error) {
      console.error(error);
      failed();
    }
  }
  host.ownerDocument.addEventListener(
    'visibilitychange',
    () => {
      globalThis.cancelAnimationFrame(request);
      if (!host.ownerDocument.hidden) {
        then = performance.now();
        dirty = true;
        request = globalThis.requestAnimationFrame(loop);
      }
    },
    { signal },
  );
  observer = new globalThis.ResizeObserver(resize);
  observer.observe(board);
  resize();
  near();
  controls();
  Object.assign(cam, goal);
  frame();
  $('load').remove();
  table?.ready?.();
  if (!data.match)
    notice(cardEdition ? 'V11 · 点「直达抽卡」体验主场三选一' : '地图试玩 · 本次进度不保存', 3200);
  request = globalThis.requestAnimationFrame(loop);
}
