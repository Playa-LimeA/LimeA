import * as T from 'three';
import { roleColors } from './role-colors.ts';

const ease = T.MathUtils.smoothstep;

// Flat paper flashes around the contact point. Draw them on the board so
// the perspective and occlusion stay correct even without a camera cut.
function flashes(color, offset) {
  const shapes = [];
  for (let i = 0; i < 8; i++) {
    const angle = ((i + offset) * Math.PI) / 4;
    const shape = new T.Shape();
    const point = (r, w) => [
      r * Math.cos(angle) - w * Math.sin(angle),
      r * Math.sin(angle) + w * Math.cos(angle),
    ];
    if (i % 2 === 0) {
      shape.moveTo(...point(0.315, 0));
      shape.lineTo(...point(0.45, -0.024));
      shape.lineTo(...point(0.45, 0.024));
    } else {
      shape.moveTo(...point(0.32, 0));
      shape.quadraticCurveTo(...point(0.4, 0), ...point(0.4, -0.057));
      shape.quadraticCurveTo(...point(0.4, 0), ...point(0.48, 0));
      shape.quadraticCurveTo(...point(0.4, 0), ...point(0.4, 0.057));
      shape.quadraticCurveTo(...point(0.4, 0), ...point(0.32, 0));
    }
    shapes.push(shape);
  }
  return new T.Mesh(
    new T.ShapeGeometry(shapes, 5),
    new T.MeshBasicMaterial({ color, transparent: true, depthWrite: false, toneMapped: false }),
  );
}

export function createImprint(tile, spread) {
  const print = tile.print;
  const ground = print.position.clone();
  const fx = new T.Group();
  fx.position.copy(ground);
  fx.position.y += 0.003;
  fx.rotation.x = -Math.PI / 2;
  const ink = flashes(roleColors(tile.ownerName).ink, 0.18);
  const gold = flashes('#ffbd35', 0.68);
  const shadow = new T.Mesh(
    new T.CircleGeometry(0.265, 48),
    new T.MeshBasicMaterial({ color: '#272448', transparent: true, depthWrite: false }),
  );
  shadow.renderOrder = 1;
  ink.renderOrder = gold.renderOrder = 3;
  fx.add(ink, gold, shadow);

  function frame({ hit, t }) {
    if (!fx.parent) print.parent.add(fx);
    const enter = ease(hit, -1, -0.63);
    const lift = 1 - Math.max(0, Math.min(1, (hit + 0.69) / 0.69)) ** 2;
    const bounce = hit < 0 ? 0 : Math.exp(-7 * hit) * Math.cos(18 * hit);
    print.visible = enter > 0;
    print.position.y = ground.y + lift * 0.6;
    print.rotation.set(0.38 * lift, -0.24 * lift + 0.055 * bounce, 0);
    print.scale.setScalar(enter * (1 + 0.55 * lift + 0.25 * bounce));
    shadow.visible = hit < 0;
    shadow.scale.setScalar(0.98 + 0.28 * lift);
    shadow.material.opacity = enter * (0.36 - 0.2 * lift);

    const pulse = ease(hit, 0, 0.83);
    ink.visible = gold.visible = hit >= 0 && pulse < 1;
    ink.scale.setScalar(0.94 + 0.39 * pulse);
    gold.scale.setScalar(0.84 + 0.48 * pulse);
    ink.material.opacity = gold.material.opacity = 1 - pulse * pulse;
    // Slow down across the visible face, accelerate into the building pad.
    const radius =
      hit < 0 ? -0.1 : 0.22 + 0.56 * Math.min(1, hit / 1.54) + 0.92 * ease(t, 0.41, 0.51);
    spread(tile, radius);
  }

  function finish() {
    print.position.copy(ground);
    print.rotation.set(0, 0, 0);
    print.scale.setScalar(1);
    print.visible = true;
    fx.removeFromParent();
    for (const part of fx.children) {
      part.geometry.dispose();
      part.material.dispose();
    }
    spread(tile);
  }
  return { frame, finish };
}
