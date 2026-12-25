import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as T from 'three';
import { roles } from './card-match.js';
import { constructionCue } from './assembly.js';
import { createImprint } from './lot-imprint.js';
import { createLotColors, tintPawn } from './lot-colors.js';
import { roleColors } from './role-colors.ts';

function batch(points) {
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), points.length);
  points.forEach(([x, y, z, color], i) => {
    mesh.setMatrixAt(i, new T.Matrix4().makeTranslation(x, y, z));
    mesh.setColorAt(i, new T.Color(color));
  });
  return mesh;
}
function hex(mesh, index) {
  const c = new T.Color();
  mesh.getColorAt(index, c);
  return '#' + c.getHexString();
}

test('只有首建会先盖章、再铺色，铺完底色后机房才开始组装', () => {
  for (const kind of ['build', 'upgrade']) {
    const phases = new Set();
    for (let i = 0; i <= 100; i++) {
      const cue = constructionCue(kind, i / 100);
      phases.add(cue.phase);
      if (cue.imprint) assert.ok(cue.assembly < 0.13);
      if (kind === 'upgrade') assert.equal(cue.assembly, i / 100);
    }
    assert.deepEqual(
      [...phases],
      kind === 'build' ? ['stamp', 'ink', 0, 1, 2, 3, 4] : [0, 1, 2, 3, 4],
    );
  }
});

test('同一业主的相邻地块共享头像材质，盖章和提前跳过仅改变本格', () => {
  const print = new T.Mesh();
  print.position.set(13, 0.278, 19.955);
  const nearby = print.clone();
  nearby.position.x++;
  const scene = new T.Group().add(nearby, print);
  const tile = { id: 12, x: 13, z: 20, lx: 12, lz: 20, level: 1, ownerName: 'GPT', print };
  const next = { ...tile, id: 13, x: 14, lx: 15, print: nearby };
  const face = batch([
    [14, 0.198, 20, 0],
    [13, 0.198, 20, 0],
    [13, 0.127, 20, 0],
    [14, 0.127, 20, 0],
  ]);
  const pads = batch([
    [12, 0.14, 20, 0],
    [15, 0.14, 20, 0],
  ]);
  const { paint, spread } = createLotColors(new T.Group().add(face, pads), [tile, next]);
  for (const lot of [tile, next]) paint(lot, new T.Group(), lot.ownerName);
  const original = face.instanceColor.array.slice();
  function wave(mesh) {
    const shader = {
      uniforms: {},
      vertexShader: T.ShaderLib.basic.vertexShader,
      fragmentShader: T.ShaderLib.basic.fragmentShader,
    };
    mesh.material.onBeforeCompile(shader);
    return shader.uniforms.front.value;
  }
  const front = wave(face);
  const back = wave(pads);
  const home = print.position.clone();
  const roleRim = hex(face, 3);
  for (const until of [0, 0.17, 0.235, 0.31, 0.48, 0.51]) {
    const animation = createImprint(tile, spread);
    animation.frame(constructionCue('build', until));
    assert.equal(front.w, 1);
    assert.equal(back.w, 0);
    assert.equal(front.z, back.z);
    assert.equal(front.x, home.x);
    assert.equal(front.y, home.z);
    assert.equal(hex(face, 3), roleRim);
    assert.equal(nearby.scale.x, 1);
    assert.equal(nearby.material, print.material);
    assert.equal(nearby.material.opacity, 1);
    if (until === 0) assert.equal(print.visible, false);
    if (until === 0.17) {
      assert.ok(print.position.y > home.y && print.scale.x > 1);
      assert.ok(front.z < 0);
      assert.notEqual(hex(face, 2), roleRim);
    }
    if (until === 0.235) {
      assert.equal(print.position.y, home.y);
      assert.ok(print.scale.x > 1);
    }
    if (until === 0.31) assert.ok(front.z > 0.28 && front.z < 0.5);
    if (until === 0.51) assert.ok(front.z > 1.6);
    animation.finish();
    assert.equal(front.w, -1);
    assert.equal(back.w, -1);
    assert.equal(scene.children.length, 2);
    assert.deepEqual(face.instanceColor.array, original);
    assert.deepEqual(print.position, home);
    assert.deepEqual(print.scale.toArray(), [1, 1, 1]);
    assert.equal(print.visible, true);
    assert.equal(print.rotation.y, 0);
  }
});

test('12 位角色各有固定主色，棋子底座和头像圈仅给当前棋子换色', () => {
  const inks = roles.map(({ avatar }) => roleColors(avatar).ink);
  assert.equal(new Set(inks).size, 12);
  const source = '#f28138';
  const base = batch([
    [0, 0, 0, source],
    [0, 0, 0, '#fffdf2'],
  ]);
  const group = new T.Group();
  const ring = new T.Mesh();
  const old = ring.material;
  old.color.set(source);
  group.add(base, new T.Group().add(ring));
  const ink = roleColors('GPT').ink;
  tintPawn(group, source, ink);
  assert.equal(hex(base, 0), ink);
  assert.equal(hex(base, 1), '#fffdf2');
  assert.equal('#' + ring.material.color.getHexString(), ink);
  assert.equal('#' + old.color.getHexString(), source);
});

test('同一批次的空地、相邻业主和公司独立换色，迁出后地块复原', () => {
  const tile = { id: 7, x: 13, z: 20, lx: 13, lz: 19, tone: '#00af94' };
  const next = { ...tile, id: 8, x: 14, lx: 14 };
  const ground = batch([
    [13, 0.198, 20, '#fff7df'],
    [14, 0.198, 20, '#fff7df'],
    [15, 0.198, 20, '#23b3b0'],
    [13, 0.14, 19, '#b1d796'],
    [13, 0.291, 19.647, tile.tone],
    [14, 0.291, 19.647, tile.tone],
    [13, 0.277, 20, '#ffffff'],
  ]);
  const { paint } = createLotColors(ground, [tile, next]);
  const draw = (t, level, owner) => {
    const block = batch([
      [0, 0.55, 0, t.tone],
      [0, 0.5, 0, '#142939'],
      [0, 0.7, 0, '#ffc05e'],
    ]);
    paint({ ...t, level }, block, owner);
    assert.equal(hex(block, 1), '#142939');
    assert.equal(hex(block, 2), '#ffc05e');
    if (level) assert.equal(hex(block, 0), roleColors(owner).ink);
  };
  draw(tile, 0);
  draw(next, 0);
  const before = ground.instanceColor.array.slice();
  assert.equal(hex(ground, 0), hex(ground, 1));
  assert.notEqual(hex(ground, 3), '#b1d796');
  draw(tile, 1, 'DeepSeek');
  const first = hex(ground, 0);
  draw(next, 1, 'GPT');
  assert.notEqual(first, hex(ground, 1));
  assert.equal(hex(ground, 0), first);
  assert.equal(hex(ground, 4), roleColors('DeepSeek').ink);
  assert.equal(hex(ground, 5), roleColors('GPT').ink);
  assert.equal(hex(ground, 2), '#23b3b0');
  draw(tile, 2, 'DeepSeek');
  draw(tile, 3, 'DeepSeek');
  assert.equal(hex(ground, 0), first);
  draw(tile, 3, 'GPT');
  assert.equal(hex(ground, 0), hex(ground, 1));
  draw(tile, 0);
  draw(next, 0);
  assert.deepEqual(ground.instanceColor.array, before);
});
