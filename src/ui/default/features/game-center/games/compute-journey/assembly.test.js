import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { commitChoice, createAssembly } from './assembly.js';
import { cards, companies } from './card-ledger.js';
import { newTrip, openTrip } from './journey-save.js';

const route = Array.from({ length: 88 }, (_, id) => {
  const company = [...companies.values()].find((c) => c.number === id + 1);
  return { id, company, kind: company ? 'company' : id ? 'lot' : 'start' };
});
const record = { ...newTrip(['DeepSeek', 'Grok', 'GPT', 'Claude'], 30, 3600, 1, false), seed: 1 };
function approach(steps) {
  return openTrip(route, { ...record, commands: [-2, 2, steps - 1] });
}

test('新建和两次升级各自只播放一次，使用上一席实际净增算力', () => {
  for (let level = 0; level < 3; level++) {
    const trip = approach(2);
    const { game } = trip;
    const lot = game.lots.find((t) => t.id === 2);
    if (level) Object.assign(lot, { owner: game.players[0], level });
    assert.equal(commitChoice(trip).next.purpose, 'build');
    const { change, next } = commitChoice(trip, 0);
    assert.equal(next, undefined);
    assert.equal(game.index, 1);
    assert.equal(change.name, 'DeepSeek');
    assert.equal(change.kind, level ? 'upgrade' : 'build');
    assert.equal(change.level, level + 1);
    assert.equal(change.total - change.before, [40, 50, 70][level]);
    trip.start(true, true);
    assert.equal(commitChoice(trip, 2).change, undefined);
  }
  const pass = approach(2);
  commitChoice(pass);
  assert.equal(commitChoice(pass, 1).change, undefined);
});

test('装机按目标槽读取旧卡，第二空槽、同名替换和放弃都保留原有回执', () => {
  const gpu = cards.get('C05-03');
  const old = cards.get('C20-01');
  for (const [gear, choice, slot] of [
    [[], 0, 0],
    [[old], 0, 1],
    [[gpu, old], 1, 1],
    [[gpu, old], 0, 0],
    [[], 1, -1],
  ]) {
    const trip = approach(4);
    trip.game.players[0].gear.push(...gear);
    const request = commitChoice(trip).next;
    assert.equal(request.purpose, 'gear');
    const { change, next } = commitChoice(trip, choice);
    assert.equal(next.kind, 'receipt');
    assert.equal(trip.game.history.length, 0);
    if (slot < 0) assert.equal(change, undefined);
    else {
      assert.equal(change.card, gpu);
      assert.equal(change.slot, slot);
      assert.equal(change.previous, gear[slot]);
      assert.equal(change.total - change.before, gpu.output - (gear[slot]?.output ?? 0));
    }
    assert.equal(commitChoice(trip, 0).change, undefined);
    assert.equal(trip.game.history.length, 1);
  }
});

test('装配中原有楼层与街面灯不动，提前结束与自然收尾都完整恢复矩阵', () => {
  const heights = [0.223, 0.299, 0.584, 0.998, 1.189, 1.29, 1.378];
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), heights.length);
  heights.forEach((y, i) =>
    mesh.setMatrixAt(
      i,
      new T.Matrix4().makeTranslation(8, y, 19).scale(new T.Vector3(0.6, 0.25, 0.4)),
    ),
  );
  const original = mesh.instanceMatrix.array.slice();
  for (const level of [1, 2, 3]) {
    const rig = createAssembly(mesh, level);
    rig.frame(0.23);
    const a = mesh.instanceMatrix.array;
    assert.deepEqual(a.slice(16, 32), original.slice(16, 32));
    if (level > 1) assert.equal(a[13], original[13]);
    if (level === 3) assert.equal(a[32 + 13], original[32 + 13]);
    assert.equal(a[96], 0);
    assert.ok(a[16 * [0, 0, 2, 3][level] + 13] > original[16 * [0, 0, 2, 3][level] + 13]);
    rig.finish();
    assert.deepEqual(a, original);
    rig.frame(0.94);
    assert.deepEqual(a, original);
  }
  mesh.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});
