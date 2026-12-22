import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Focus, Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { buildOffice } from './office';
import { picture } from './pack';

const ideaIcon = picture('icons/ideas.svg');
const teamIcon = picture('icons/staff.svg');

const anchors = [
  ['ideas', -2.15, 2.19, -1.45, ideaIcon],
  ['staff', 3.8, 1.82, -1.37, teamIcon],
] as const;
export function Office({
  open,
  day,
}: {
  open: (id: (typeof anchors)[number][0]) => void;
  day: number;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const controls = useRef<(d: number) => void>(() => {});
  const [offline, setOffline] = useState(false);
  const { t } = useTranslation('shell', { keyPrefix: 'gameCenter.world' });
  useEffect(() => {
    const el = mount.current!;
    const canvas = el.querySelector('canvas')!;
    const context = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!context) {
      setOffline(true);
      return;
    }
    const renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true });
    renderer.setPixelRatio(Math.min(1.5, devicePixelRatio));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#9ec9d5');
    scene.fog = new THREE.Fog('#b6d6ed', 28, 46);
    const camera = new THREE.OrthographicCamera(-10, 10, 8, -8, 0.1, 82);
    const light = new THREE.DirectionalLight('#fff0d8', 2.02);
    light.position.set(-6, 14, 7);
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    Object.assign(light.shadow.camera, {
      left: -13,
      right: 13,
      bottom: -14,
      top: 14,
      near: 0.1,
      far: 45,
    });
    light.shadow.normalBias = 0.017;
    light.shadow.bias = -0.00028;
    scene.add(new THREE.HemisphereLight('#e7f6ff', '#ffddcf', 1.68), light);
    const animate = buildOffice(scene);
    const tags = el.querySelectorAll<HTMLElement>('[data-pin]');
    let zoom = 1,
      angle = 0.58,
      tilt = 0.73;
    function redraw() {
      const { clientWidth: w, clientHeight: h } = el;
      if (w < 1 || h < 1) return;
      const width = Math.max(18.6, (13.9 * w) / h) / zoom;
      camera.left = -width / 2;
      camera.right = width / 2;
      camera.top = (width * h) / w / 2;
      camera.bottom = -camera.top;
      camera.position.set(
        23 * Math.sin(angle) * Math.cos(tilt),
        0.45 + 23 * Math.sin(tilt),
        23 * Math.cos(angle) * Math.cos(tilt),
      );
      camera.lookAt(0, 0.45, 0);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      tags.forEach((tag, i) => {
        const [, x, y, z] = anchors[i]!;
        const p = new THREE.Vector3(x, y, z).project(camera);
        tag.style.left = (p.x + 1) * 50 + '%';
        tag.style.top = (1 - p.y) * 50 + '%';
      });
      renderer.render(scene, camera);
    }
    controls.current = (d) => {
      if (!d) {
        zoom = 1;
        angle = 0.58;
        tilt = 0.73;
      } else zoom = THREE.MathUtils.clamp(zoom + d, 0.77, 1.58);
      redraw();
    };
    function wheel(e: WheelEvent) {
      e.preventDefault();
      controls.current(e.deltaY < 0 ? 0.09 : -0.09);
    }
    function down(e: PointerEvent) {
      if (e.button === 0) canvas.setPointerCapture(e.pointerId);
    }
    function move(e: PointerEvent) {
      if (!canvas.hasPointerCapture(e.pointerId)) return;
      angle = THREE.MathUtils.clamp(angle - e.movementX * 0.006, 0.12, 1.35);
      tilt = THREE.MathUtils.clamp(tilt + e.movementY * 0.004, 0.43, 1.08);
      redraw();
    }
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      if (!el.clientWidth || !el.clientHeight || context?.isContextLost()) return;
      renderer.setSize(el.clientWidth, el.clientHeight, false);
      redraw();
      if (!reduced.matches) frame = requestAnimationFrame(tick);
    });
    resize.observe(el);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    const lost = () => {
      cancelAnimationFrame(frame);
      setOffline(true);
    };
    canvas.addEventListener('webglcontextlost', lost);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0,
      last = 0;
    function tick(time: number) {
      if (!reduced.matches && !document.hidden && time - last > 40) {
        last = time;
        animate(time / 1000);
        renderer.render(scene, camera);
      }
      frame = requestAnimationFrame(tick);
    }
    animate(0);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('webglcontextlost', lost);
      const disposable = new Set<{ dispose: () => void }>();
      scene.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          disposable.add(node.geometry);
          disposable.add(node.material);
        }
        if (node instanceof THREE.InstancedMesh) disposable.add(node);
      });
      for (const item of disposable) item.dispose();
      light.shadow.dispose();
      renderer.dispose();
      controls.current = () => {};
    };
  }, []);
  return (
    <div className="lw-scene" ref={mount} data-dusk={day % 3 === 0}>
      <canvas aria-label={t('office')} />
      {!offline &&
        anchors.map(([id, , , , icon]) => (
          <button
            key={id}
            className="lw-pin"
            data-pin={id}
            title={t(id)}
            aria-label={t(id)}
            onClick={() => open(id)}
          >
            <img src={icon} alt="" width="22" draggable={false} />
          </button>
        ))}
      {offline ? (
        <p className="lw-offline">{t('no3d')}</p>
      ) : (
        <div className="lw-camera">
          {(
            [
              [1, Plus, 'zoomIn'],
              [-1, Minus, 'zoomOut'],
              [0, Focus, 'reset'],
            ] as const
          ).map(([dir, Icon, label]) => (
            <button
              key={label}
              title={t(label)}
              aria-label={t(label)}
              onClick={() => controls.current(dir * 0.12)}
            >
              <Icon size={17} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
