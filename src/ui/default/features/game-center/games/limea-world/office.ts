import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Coordinates are in metres, Y up. Batch the static furniture by shape, not by colour.
export function buildOffice(scene: THREE.Scene) {
  const std = new THREE.MeshStandardMaterial({ roughness: 0.85, flatShading: true });
  const shapes = {
    block: new THREE.BoxGeometry(),
    soft: new RoundedBoxGeometry(1, 1, 1, 2, 0.115),
    round: new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
    leaf: new THREE.DodecahedronGeometry(0.5, 0),
    ball: new THREE.SphereGeometry(0.5, 16, 12),
  };
  type Shape = keyof typeof shapes;
  const items = new Map<Shape, { matrix: THREE.Matrix4; color: THREE.Color }[]>();
  function put(
    shape: Shape,
    c: string,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    ry = 0,
    rz = 0,
    rx = 0,
  ) {
    const t = new THREE.Object3D();
    t.position.set(x, y, z);
    t.scale.set(w, h, d);
    t.rotation.set(rx, ry, rz);
    t.updateMatrix();
    const list = items.get(shape) ?? [];
    list.push({ matrix: t.matrix, color: new THREE.Color(c) });
    items.set(shape, list);
  }
  const b = (...a: Parameters<typeof put> extends [unknown, ...infer T] ? T : never) =>
    put('block', ...a);
  const soft = (...a: Parameters<typeof b>) => put('soft', ...a);
  const cyl = (c: string, x: number, y: number, z: number, w: number, h: number) =>
    put('round', c, x, y, z, w, h, w);
  const white = '#fff7e9',
    oak = '#bc7046',
    birch = '#f2bd7e',
    ink = '#23344c',
    sea = '#167781',
    gold = '#ffad32',
    coral = '#fd6642',
    leaf = '#53ad6b';
  const palette = [gold, sea, coral, ink, white, '#71bdd1'];
  function plant(x: number, z: number, h = 1, y = 0) {
    cyl(white, x, y + h * 0.18, z, h * 0.42, h * 0.36);
    cyl('#604538', x, y + h * 0.36, z, h * 0.37, 0.024);
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4;
      put(
        'leaf',
        [leaf, '#95c946', '#26876c'][i % 3]!,
        x + Math.sin(a) * h * 0.146,
        y + h * (0.57 + (i % 3) * 0.08),
        z + Math.cos(a) * h * 0.146,
        h * 0.19,
        h * 0.66,
        h * 0.21,
        a,
        0,
        0.23 + i * 0.15,
      );
    }
  }
  // Garden street, curb stones, bike lane, zebra crossings and an avenue of plane trees.
  b('#80b574', 0, -0.9, 0, 75, 0.45, 75);
  b('#50667a', 0, -0.7, 8.6, 62, 0.12, 4.8);
  b('#50667a', 10, -0.7, 0, 4.8, 0.12, 60);
  b('#c2c9bf', 0, -0.63, 0, 15, 0.18, 12);
  for (let i = -20; i < 24; i++) {
    b('#e3dfcf', i * 1.56, -0.56, 6.02, 1.51, 0.16, 0.24);
    b('#e3dfcf', 7.51, -0.56, i * 1.56, 0.22, 0.16, 1.51);
    b(white, i * 2.5, -0.624, 8.6, 1, 0.025, 0.08);
    b(white, 10, -0.624, i * 2.5, 0.08, 0.025, 1);
  }
  for (let i = 0; i < 8; i++) {
    b(white, 5.8, -0.62, 6.65 + i * 0.54, 1.65, 0.025, 0.3);
    b(white, 8.1 + i * 0.54, -0.62, 4.55, 0.3, 0.025, 1.55);
  }
  for (let i = 0; i < 19; i++) {
    b('#b8bfb9', -6.95 + i * 0.75, -0.53, 5.15, 0.018, 0.02, 1.8);
    b('#b8bfb9', 6.85, -0.53, -5 + i * 0.56, 1.3, 0.02, 0.018);
  }
  function tree(x: number, z: number, size: number) {
    cyl('#845035', x, 0.38, z, 0.25, 2.4);
    for (let i = 0; i < 6; i++)
      put(
        'leaf',
        ['#438963', '#4ba35f', '#66b353', '#92c94d', '#74af44', '#539958'][i]!,
        x + Math.cos(i * 2) * 0.5,
        1.5 + size * 0.46 + Math.sin(i * 4) * 0.45,
        z + Math.sin(i * 2) * 0.52,
        size * (0.72 + i * 0.04),
        size,
        size * 0.82,
        i,
      );
  }
  for (let i = 0; i < 11; i++) {
    tree(-8.1, -11 + i * 1.68, 2 + (i % 3) * 0.37);
    tree(-8 + i * 1.4, -6.6, 1.7 + (i % 4) * 0.32);
    tree(14, -10 + i * 2, 2.6);
    tree(-10 + i * 2.3, 13, 2);
  }
  for (const x of [-5, 0, 4.25]) {
    soft('#64806b', x, -0.32, 5.15, 1.65, 0.42, 0.69);
    for (let i = 0; i < 6; i++)
      put('leaf', i % 2 ? leaf : '#89bd4d', x - 0.77 + i * 0.29, 0.03, 5.15, 0.72, 0.69, 0.66, i);
  }
  for (const x of [-4.2, 3.3]) {
    cyl(ink, x, 0.86, 5.69, 0.1, 2.8);
    cyl(ink, x, -0.22, 5.69, 0.22, 0.6);
    b(ink, x, 2.23, 6.01, 0.095, 0.12, 0.74);
    soft(ink, x, 2.21, 6.53, 0.33, 0.13, 0.68);
    soft('#fff3bc', x, 2.14, 6.53, 0.28, 0.06, 0.6);
  }
  for (let i = 0; i < 7; i++) {
    const x = -14 + 3.15 * i;
    const height = 3 + (i % 3) * 1.52;
    b(['#acc5ce', '#d9be9b', '#9bb4be'][i % 3]!, x, height / 2 - 0.55, -10.5, 3.09, height, 4.2);
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++)
        b(k === i % 3 ? '#fce4a9' : '#59788c', x - 1 + k, 0.36 + j * 1.22, -8.37, 0.69, 0.79, 0.08);
    b(white, x, height - 0.55, -10.5, 3.15, 0.18, 4.3);
  }
  // Cutaway, ash floor and tall corner windows.
  b('#38495c', 0, -0.29, 0, 12.6, 0.47, 8.4);
  for (let i = 0; i < 24; i++) {
    b(
      ['#eac393', '#e5b888', '#edc698', '#eabe8d', '#e8bf91'][i % 5]!,
      0,
      -0.06,
      -3.83 + i * 0.334,
      12.25,
      0.12,
      0.33,
    );
    for (let j = 0; j < 3; j++)
      b('#d7ac7a', -5.9 + j * 4 + ((i * 1.64) % 3.7), 0.001, -3.83 + i * 0.334, 0.015, 0.004, 0.33);
  }
  b(white, 0, 0.025, 4.08, 12.55, 0.22, 0.18);
  b(white, 6.18, 0.025, 0, 0.18, 0.22, 8.25);
  b('#e6ece5', -6.12, 1.54, 0, 0.23, 3.1, 8.32);
  b('#45757a', -6, 1.39, -0.54, 0.1, 2.8, 5.6);
  b(white, -6.1, 3.12, 0, 0.32, 0.09, 8.4);
  b('#e4eddf', 0, 0.38, -4.06, 12.35, 0.76, 0.22);
  b(white, 0, 3.02, -4.06, 12.35, 0.25, 0.28);
  b(ink, 0, 0.79, -4, 12.4, 0.12, 0.28);
  for (let i = 0; i <= 8; i++) {
    b(ink, -6 + i * 1.51, 1.88, -4.04, 0.095, 2.18, 0.14);
    if (i % 2 === 0) b(white, -6 + i * 1.51, 1.64, -4.12, 0.2, 3.15, 0.27);
  }
  b(ink, 0, 2.49, -4, 12.1, 0.06, 0.09);
  // Acoustic timber fins and a wall display.
  for (let i = 0; i < 17; i++) b(oak, 3.24 + i * 0.16, 1.49, -3.93, 0.118, 3, 0.18);
  b(ink, 4.48, 1.98, -3.79, 2.17, 1.27, 0.1);
  b('#0b535c', 4.48, 1.98, -3.73, 2.02, 1.12, 0.04);
  for (let i = 0; i < 8; i++)
    b(
      i % 3 ? '#66e0c0' : gold,
      3.75 + i * 0.208,
      1.64 + 0.04 * i,
      -3.695,
      0.128,
      0.19 + i * 0.08,
      0.022,
    );
  function table(x: number, z: number, w: number, d: number) {
    soft(oak, x, 0.78, z, w, 0.13, d);
    soft(birch, x, 0.85, z, w + 0.05, 0.085, d + 0.05);
    for (const k of [-1, 1])
      for (const l of [-1, 1])
        b(ink, x + k * (w * 0.5 - 0.16), 0.415, z + l * (d * 0.5 - 0.14), 0.087, 0.77, 0.095);
  }
  function chair(x: number, z: number, facing: number, c: string) {
    cyl(ink, x, 0.28, z, 0.12, 0.4);
    for (let i = 0; i < 3; i++) b(ink, x, 0.105, z, 0.71, 0.07, 0.066, (i * Math.PI) / 3);
    soft(c, x, 0.5, z, 0.68, 0.16, 0.63);
    soft(c, x, 0.84, z + facing * 0.314, 0.72, 0.75, 0.135);
    b(ink, x, 0.82, z + facing * 0.394, 0.42, 0.095, 0.046);
  }
  // Strategy room with a wall of windows and a low glass divider.
  soft('#4c9192', 3.68, 0.022, -1.32, 4.1, 0.055, 4.44);
  soft('#71aeaa', 3.68, 0.054, -1.32, 3.94, 0.03, 4.28);
  table(3.72, -1.38, 2.96, 1.27);
  for (const dir of [-1, 1])
    for (let n = 0; n < 3; n++) chair(2.68 + n * 1.06, -1.38 + dir, dir, dir === 1 ? ink : white);
  plant(3.62, -1.38, 0.52, 0.9);
  soft(white, 4.58, 0.914, -1.27, 0.49, 0.04, 0.35, 0.25);
  for (let i = 0; i < 4; i++) b(ink, 1.27, 1.28, -3.88 + i * 0.84, 0.065, 2.48, 0.065);
  for (const y of [0.08, 2.52]) b(ink, 1.27, y, -2.62, 0.075, 0.074, 2.6);
  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(0.02, 2.4, 2.5),
    new THREE.MeshStandardMaterial({
      color: '#b1edff',
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
    }),
  );
  glass.position.set(1.27, 1.3, -2.62);
  scene.add(glass);
  // Founder desk and assistant, with keyboards, coffee, laptops and a task lamp.
  soft('#c27448', -2.14, 0.016, -1.77, 4.65, 0.038, 3.55);
  soft('#e59c61', -2.14, 0.037, -1.77, 4.52, 0.025, 3.4);
  table(-2.06, -1.4, 3.45, 1.19);
  chair(-2.15, -2.46, -1, '#27435b');
  soft('#366268', -2.1, 0.909, -1.43, 2.08, 0.035, 0.77);
  function display(x: number, z: number) {
    soft(ink, x, 0.932, z, 0.55, 0.06, 0.3);
    b(ink, x, 1.16, z, 0.09, 0.49, 0.08);
    soft('#24304a', x, 1.52, z, 1.24, 0.8, 0.108);
    b('#72cfd9', x, 1.52, z + 0.057, 1.14, 0.66, 0.02);
    b('#2d6184', x - 0.37, 1.52, z + 0.078, 0.3, 0.64, 0.02);
    for (let i = 0; i < 4; i++)
      b(white, x + 0.13, 1.72 - i * 0.103, z + 0.078, 0.52 - i * 0.07, 0.045, 0.02);
    soft(white, x, 0.947, z + 0.46, 0.78, 0.049, 0.25);
    soft(white, x + 0.61, 0.966, z + 0.48, 0.14, 0.078, 0.19);
  }
  display(-2.15, -1.65);
  plant(-3.4, -1.45, 0.74, 0.9);
  cyl(coral, -0.85, 1.01, -1.23, 0.18, 0.24);
  cyl('#63392e', -0.85, 1.14, -1.23, 0.143, 0.01);
  for (let i = 0; i < 3; i++)
    soft(palette[i]!, -1.08, 0.93 + i * 0.064, -1.72, 0.48, 0.061, 0.34, 0.12 * i);
  // Compact editorial desk with a seated figure.
  table(-2.12, 1.77, 3.27, 1.16);
  chair(-2.2, 0.88, -1, ink);
  soft('#4a5c82', -2.17, 0.9, 0.96, 0.55, 0.83, 0.46);
  put('ball', '#ffd1a6', -2.17, 1.51, 1.04, 0.7, 0.71, 0.68);
  put('ball', '#193c69', -2.17, 1.63, 0.955, 0.81, 0.76, 0.79);
  soft('#234d80', -2.15, 1.8, 1.28, 0.69, 0.25, 0.16, 0, 0.15);
  for (const k of [-1, 1]) {
    put('ball', ink, -2.17 + k * 0.14, 1.52, 1.366, 0.061, 0.098, 0.044);
    soft('#245385', -2.17 + k * 0.34, 1.36, 1.02, 0.16, 0.75, 0.36);
    soft(white, -2.17 + k * 0.32, 1.04, 1.25, 0.185, 0.23, 0.54);
    put('ball', '#ffd1a6', -2.17 + k * 0.32, 1.03, 1.55, 0.17, 0.16, 0.22);
  }
  soft('#dae4e7', -2.16, 0.931, 1.65, 1, 0.06, 0.6);
  soft('#698598', -2.16, 1.26, 1.95, 1, 0.67, 0.07, 0, 0, 0.16);
  put('ball', white, -2.16, 1.26, 2, 0.13, 0.13, 0.045);
  plant(-0.86, 1.94, 0.59, 0.89);
  cyl(gold, -3.33, 0.94, 1.88, 0.38, 0.06);
  cyl(oak, -3.33, 1.24, 1.88, 0.04, 0.57);
  cyl(gold, -3.33, 1.57, 1.88, 0.43, 0.24);
  // Reading nook and lounge.
  soft('#e3e7d8', 3.54, 0.03, 2.51, 4.55, 0.07, 2.56);
  for (let i = 0; i < 9; i++) b('#d3d4bf', 1.55 + 0.48 * i, 0.073, 2.51, 0.041, 0.01, 2.31);
  soft('#c35734', 3.69, 0.33, 1.67, 3.16, 0.44, 1.05);
  soft('#ec7841', 3.69, 0.737, 1.23, 3.18, 1.12, 0.35);
  for (let i = 0; i < 3; i++) soft('#ffa954', 2.77 + i * 0.93, 0.593, 1.8, 0.9, 0.223, 0.84);
  for (const x of [2.16, 5.22]) soft('#f79443', x, 0.65, 1.71, 0.24, 0.68, 1.16);
  for (const x of [2.57, 4.8])
    soft(x < 3 ? white : sea, x, 0.96, 1.52, 0.54, 0.56, 0.23, 0.1, 0.22, 0.18);
  cyl(ink, 3.55, 0.285, 3.02, 0.52, 0.48);
  cyl(birch, 3.55, 0.555, 3.02, 1.36, 0.12);
  soft(ink, 3.55, 0.65, 2.92, 0.55, 0.086, 0.42, 0.45);
  cyl(white, 3.13, 0.71, 3.05, 0.16, 0.21);
  for (const [x, z, h] of [
    [-5.4, -3.1, 2.1],
    [0.45, -3.26, 1.52],
    [5.61, -3, 1.56],
    [-5.2, 3.25, 1.46],
    [5.6, 3.33, 1.55],
    [0.56, 1.65, 1.18],
  ] as const)
    plant(x, z, h);
  // Bookcase and framed prints.
  for (const z of [-2.55, 0.14]) b(oak, -5.63, 1.32, z, 0.66, 2.64, 0.09);
  for (let j = 0; j < 5; j++) {
    b(birch, -5.63, 0.23 + j * 0.59, -1.2, 0.68, 0.068, 2.74);
    if (j === 4) break;
    for (let i = 0; i < 13; i++) {
      if (i % 5 === j) continue;
      const h = 0.27 + ((i * j + 1) % 4) * 0.059;
      b(
        palette[(i + 2 * j) % 6]!,
        -5.59,
        0.27 + j * 0.59 + h / 2,
        -2.35 + i * 0.187,
        0.49,
        h,
        0.16,
      );
    }
  }
  for (const z of [1.29, 2.74]) {
    b(oak, -5.96, 1.91, z, 0.08, 1.39, 1.16);
    b(white, -5.9, 1.91, z, 0.049, 1.28, 1.04);
    put('ball', z < 2 ? gold : sea, -5.86, 2, z, 0.05, 0.65, 0.65);
    b(z < 2 ? coral : ink, -5.85, 1.68, z, 0.04, 0.26, 0.85);
  }
  for (const [shape, list] of items) {
    const mesh = new THREE.InstancedMesh(shapes[shape], std, list.length);
    list.forEach((item, i) => {
      mesh.setMatrixAt(i, item.matrix);
      mesh.setColorAt(i, item.color);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  // Car moves along the same lane for either travel direction.
  const cars = [coral, '#64d3de', gold].map((c, i) => {
    const car = new THREE.Group();
    function part(color: string, x: number, y: number, z: number, w: number, h: number, d: number) {
      const mesh = new THREE.Mesh(shapes.soft, new THREE.MeshStandardMaterial({ color }));
      mesh.scale.set(w, h, d);
      mesh.position.set(x, y, z);
      car.add(mesh);
    }
    part(c, 0, 0.4, 0, 2.28, 0.49, 1.05);
    part(ink, -0.09, 0.78, 0, 1.45, 0.53, 0.94);
    part(c, -0.09, 1.06, 0, 1.32, 0.1, 0.96);
    for (const side of [-1, 1]) {
      part(c, -0.01, 0.77, 0.47 * side, 0.1, 0.52, 0.035);
      for (const x of [-0.72, 0.72]) part(ink, x, 0.237, side * 0.49, 0.436, 0.432, 0.212);
      part(white, 1.12, 0.49, 0.31 * side, 0.069, 0.156, 0.23);
    }
    car.position.set(i === 1 ? 8.72 : 0, -0.62, i === 1 ? 0 : 7.51);
    if (i === 1) car.rotation.y = Math.PI / 2;
    scene.add(car);
    return car;
  });
  return (time: number) => {
    cars[0]!.position.x = ((time * 2.8 + 16) % 39) - 20;
    cars[2]!.position.x = ((time * 2.8 + 3) % 39) - 20;
    cars[1]!.position.z = 19 - ((time * 2.41 + 18) % 38);
  };
}
