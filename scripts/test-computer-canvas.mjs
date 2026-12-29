import { withComputerWindow } from './fixtures/computer-window.mjs';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile, writeFile } from 'node:fs/promises';
import { windowProbe } from '../src/main/computer/windows.ts';
import { openNative } from '../src/main/computer/native.ts';
import { visualFrame, visualPlan, stillMatches } from '../src/main/computer/visual.ts';
import assert from 'node:assert/strict';

const n = await openNative(
  resolve(process.argv[2] ?? 'resources/computer-use/win-x64'),
  AbortSignal.timeout(35000),
);
try {
  await withComputerWindow(async ({ dir, exe, id, signal }) => {
    const probe = windowProbe();
    const target = probe.inspect(Number(id));
    assert.equal(target?.exe, exe);
    console.log('fixture foreground', probe.foreground(target));

    const win = await n.bind(exe, id, signal);
    console.log('bound foreground', probe.foreground(target));
    for (let i = 0; i < 30 && !probe.foreground(target); i++) await delay(150);
    for (const action of ['mouseMove', 'click', 'pressKey']) {
      await delay(850);
      const before = await visualFrame(win, target, probe, signal);
      assert.equal(before.shown.length, 0);
      const input = action === 'pressKey' ? { action, key: 'w' } : { action, x: 200, y: 120 };
      const plan = visualPlan({ ...input, observationId: before.data.id }, before);
      await delay(300);
      const current = await visualFrame(win, target, probe, signal);
      assert.ok(await stillMatches(before, current, action === 'pressKey' ? undefined : input));
      const check = () => {
        probe.guard(target, plan.point);
        assert.equal(probe.held(), false);
        assert.ok(probe.idle());
      };
      await win.system(plan.method, plan.args, signal, check);
      await delay(350);
      const file = action === 'mouseMove' ? 'hover' : action === 'click' ? 'click' : 'key';
      const result = await readFile(join(dir, file + '.txt'), 'utf8');
      if (action === 'mouseMove')
        assert.ok(result.split(',').every((n, i) => Math.abs(Number(n) - [200, 120][i]) <= 1));
      else assert.equal(result, 'hit');
      console.log('PASS: foreground', action);
    }
    const b = (await win.screenshot(signal)).bounds;
    await writeFile(join(dir, 'cover.txt'), '');
    await delay(600);
    assert.throws(() => probe.guard(target, { x: b.x + 200, y: b.y + 120 }));
    await assert.rejects(visualFrame(win, target, probe, signal));
    console.log('PASS: same-process foreground replacement blocks stale actions');
  }, true);
} finally {
  await n.dispose();
}
