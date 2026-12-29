import { withComputerWindow } from './fixtures/computer-window.mjs';
import { resolve, join } from 'node:path';
import koffi from 'koffi';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { observation, prepareAction } from '../src/main/computer/observation.ts';
import { openNative } from '../src/main/computer/native.ts';
import { windowProbe } from '../src/main/computer/windows.ts';
import assert from 'node:assert/strict';

await withComputerWindow(async ({ dir, exe, id, signal }) => {
  const probe = windowProbe();
  const target = probe.list().find((w) => w.id === Number(id));
  assert.ok(target);
  probe.verify(target);
  const native = await openNative(
    resolve(process.argv[2] ?? 'resources/computer-use/win-x64'),
    signal,
  );
  try {
    const win = await native.bind(exe, id, signal);
    const state = await win.read(signal);
    assert.equal(state.windowId, id);
    await delay(850);
    const next = await win.read(signal);
    const initial = await observation(next);
    const edit = initial.all.find((e) => e.name === 'Notes');
    assert.ok(edit?.writable);
    const text = '周五到货';
    const plan = prepareAction(
      { action: 'setValue', ref: edit.ref, observationId: initial.data.id, text },
      initial,
    );
    await win.act('setValue', plan.args, signal);
    const updated = await observation(await win.read(signal));
    assert.match(updated.data.text, /周五到货/);
    const button = updated.shown.find((e) => e.name === 'Run test');
    assert.ok(button?.invoke);
    const click = prepareAction(
      { action: 'invoke', ref: button.ref, observationId: updated.data.id },
      updated,
    );
    assert.equal(click.review, true);
    await win.act('invoke', click.args, signal);
    await delay(400);
    assert.equal(await readFile(join(dir, 'clicked.txt'), 'utf8'), text);
    const after = await win.read(signal);
    assert.match(after.tree, /Confirmed/);
    assert.throws(() =>
      prepareAction({ action: 'invoke', ref: button.ref, observationId: initial.data.id }, updated),
    );

    const img = await win.screenshot(signal);
    const captured = await observation(after, img);
    assert.ok(captured.data.image?.data);
    probe.validateFrame(target, img.bounds);
    assert.throws(() => probe.validateFrame(target, { ...img.bounds, x: -50000 }));
    const row = captured.all.find((e) => e.name === 'Rows');
    assert.ok(row);
    const cursor = koffi.load('user32.dll').func('int GetCursorPos(void*)');
    const pos = () => {
      const p = Buffer.alloc(8);
      assert.ok(cursor(p));
      return p;
    };
    const before = pos();
    probe.scroll(target, row.box[0] + 15, row.box[1] + 15, 1);
    assert.deepEqual(pos(), before);
    await delay(450);
    assert.ok(Number(await readFile(join(dir, 'wheel.txt'), 'utf8')) > 0);
    assert.throws(() => probe.scroll(target, -50000, 5, 1));
    await writeFile(join(dir, 'move.txt'), '');
    await delay(450);
    assert.throws(() => probe.verify(target));
    assert.throws(() => probe.scroll(target, row.box[0] + 15, row.box[1] + 15, 1));
    console.log(
      'PASS: selected window, UIA setValue, invoke, readback, stale ref, screenshot, targeted scroll, stationary pointer and moved-window refusal',
      img.pixelWidth,
      img.pixelHeight,
    );
    assert.equal(img.windowId, id);
  } finally {
    await native.dispose();
  }
});
