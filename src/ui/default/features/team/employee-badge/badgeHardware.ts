// Adapted from LimeAui's EmployeeBadge at fa05659.
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Path,
  RepeatWrapping,
  Shape,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

type Own = <T extends { dispose(): void }>(resource: T) => T;

function outline<T extends Shape | Path>(
  path: T,
  left: number,
  bottom: number,
  width: number,
  height: number,
  radius: number,
) {
  const right = left + width,
    top = bottom + height;
  path.moveTo(left + radius, bottom);
  path.lineTo(right - radius, bottom);
  path.quadraticCurveTo(right, bottom, right, bottom + radius);
  path.lineTo(right, top - radius);
  path.quadraticCurveTo(right, top, right - radius, top);
  path.lineTo(left + radius, top);
  path.quadraticCurveTo(left, top, left, top - radius);
  path.lineTo(left, bottom + radius);
  path.quadraticCurveTo(left, bottom, left + radius, bottom);
  return path;
}

export function makeHardware(badge: Group, own: Own) {
  // The two printed faces live in the DOM. The depth-only caps let the ring pass through the slot.
  const body = outline(new Shape(), -512, -364, 1024, 728, 37);
  body.holes.push(outline(new Path(), -75, 294, 150, 28, 14));
  const geometry = own(
    new ExtrudeGeometry(body, { depth: 4, bevelEnabled: false, curveSegments: 12 }),
  );
  geometry.translate(0, 0, -2);
  const depth = own(new MeshBasicMaterial({ colorWrite: false }));
  const edge = own(
    new MeshStandardMaterial({ color: '#c7d2ca', roughness: 0.38, side: DoubleSide }),
  );
  const rim = new Mesh(geometry, [depth, edge]);
  rim.renderOrder = -1;
  badge.add(rim);

  const steel = own(new MeshStandardMaterial({ color: '#d7dfe0', metalness: 1, roughness: 0.22 }));
  const ring = new Mesh(own(new TorusGeometry(53, 6.5, 12, 56)), steel);
  ring.position.y = 358;
  ring.rotation.y = 0.92;
  badge.add(ring);
  const eyelet = new Mesh(own(new TorusGeometry(16, 4.6, 10, 32)), steel);
  eyelet.position.y = 414;
  eyelet.rotation.y = -0.16;
  badge.add(eyelet);
  const clamp = new Mesh(own(new RoundedBoxGeometry(84, 58, 24, 3, 9)), steel);
  clamp.position.y = 452;
  badge.add(clamp);
  const lip = new Mesh(own(new BoxGeometry(72, 3, 24)), steel);
  lip.position.y = 476;
  badge.add(lip);

  const weave = document.createElement('canvas');
  weave.width = 16;
  weave.height = 16;
  const ctx = weave.getContext('2d')!;
  const texture = own(new CanvasTexture(weave));
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(7, 27);
  function setAccent(color: string) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 16, 16);
    for (let i = 0; i < 16; i += 4) {
      ctx.fillStyle = 'rgb(255 255 255 / 16%)';
      ctx.fillRect(i, 0, 1, 16);
      ctx.fillStyle = 'rgb(0 0 0 / 14%)';
      ctx.fillRect(0, i, 16, 1);
    }
    texture.needsUpdate = true;
  }
  const segments = 30;
  const positions = new Float32Array(6 * (segments + 1));
  const uv: number[] = [],
    indices: number[] = [];
  for (let row = 0; row <= segments; row++) {
    uv.push(0, row / segments, 1, row / segments);
    if (row < segments) {
      const i = row * 2;
      indices.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
  }
  const ribbon = own(new BufferGeometry());
  const position = new BufferAttribute(positions, 3);
  ribbon.setAttribute('position', position);
  ribbon.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  ribbon.setIndex(indices);
  const fabric = own(new MeshBasicMaterial({ map: texture, side: DoubleSide, toneMapped: false }));
  const strap = new Mesh(ribbon, fabric);
  strap.frustumCulled = false;
  const end = new Vector3(),
    right = new Vector3();
  function pose(anchorY: number, twist: number) {
    badge.updateWorldMatrix(true, false);
    end.set(0, 478, 0).applyMatrix4(badge.matrixWorld);
    right.set(1, 0, 0).transformDirection(badge.matrixWorld);
    for (let row = 0; row <= segments; row++) {
      const t = row / segments,
        ease = t * t * (3 - 2 * t);
      const x = end.x * ease,
        y = anchorY + (end.y - anchorY) * t;
      const z = end.z * ease + Math.sin(Math.PI * t) * 14;
      const angle = twist * ease;
      const dx = Math.cos(angle) * 38,
        dy = right.y * 38 * ease,
        dz = -Math.sin(angle) * 38;
      position.setXYZ(row * 2, x - dx, y - dy, z - dz);
      position.setXYZ(row * 2 + 1, x + dx, y + dy, z + dz);
    }
    position.needsUpdate = true;
  }
  return { strap, pose, setAccent };
}
