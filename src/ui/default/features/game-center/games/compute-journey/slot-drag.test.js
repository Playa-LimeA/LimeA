import { test } from 'node:test';
import assert from 'node:assert/strict';
import { socketHit } from './slot-drag.js';

test('装机命中按卡的金手指判断，抓住风扇或下沿都可松手，支持一路拖到槽上', () => {
  for (const width of [326, 648, 702]) {
    const u = width / 100;
    const y = 90;
    const socket = { x: 16 * u, y: y + 43 * u, width: 68 * u, height: 5 * u };
    const pins = { x: 25 * u, y: y + 23 * u, width: 50 * u, height: 4 * u };
    const hit = (dx, dy, grip) =>
      socketHit(dx * u, dy * u, y + (grip + dy) * u, socket, pins, width);
    assert.ok(hit(0, 17, 12));
    assert.ok(hit(-5, 17, 26));
    assert.ok(hit(4, 33, 12));
    assert.ok(!hit(0, 0, 20));
    assert.ok(!hit(0, 11, 22));
    assert.ok(!hit(14, 19, 14));
    assert.ok(!hit(0, 48, 14));
  }
});
