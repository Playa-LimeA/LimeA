import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemblySound, createCuePlayer, cueGain, auditions } from './journey-cues.ts';
import { constructionCue } from './assembly.js';

test('机房各层首次接触才响，快进和升级不补播盖章', () => {
  function sequence(kind, cpu = false, speed = 1) {
    const events = [];
    let last;
    for (let i = 0; i <= 1000; i++) {
      const frame = constructionCue(kind, i / 1000);
      const sound = assemblySound(frame, cpu, speed);
      if (sound && last !== sound) events.push([Math.round(frame.t * 4020), sound]);
      last = sound;
    }
    return events;
  }
  const build = sequence('build');
  const preview = auditions.find((row) => row.title === '买地建站').events;
  assert.deepEqual(
    build.map((e) => e[1]),
    ['stamp', 'wave', 'base', 'snap', 'key', 'lock', 'ready'],
  );
  for (const [i, [time, key]] of build.entries()) {
    assert.equal(preview[i][1], key);
    assert.ok(Math.abs(time - build[0][0] - preview[i][0]) < 10);
  }
  assert.deepEqual(
    sequence('upgrade').map((e) => e[1]),
    build.slice(2).map((e) => e[1]),
  );
  assert.equal(sequence('build', true).length, 1);
  assert.deepEqual(sequence('build', true, 3), []);
  assert.deepEqual(sequence('upgrade', true, 12), []);
  assert.deepEqual(
    [2, 3, 4].map((p) => assemblySound(p, false, 1)),
    ['slide', 'lock', 'power'],
  );
  assert.equal(assemblySound(3, true, 3), undefined);
});

test('走格交替，插槽抖动和重复聊天不叠音，独立动作不被吞掉', () => {
  let ms = 0;
  const played = [];
  const emit = createCuePlayer(
    (id) => played.push(id),
    () => ms,
  );
  emit('step');
  emit('message');
  emit('pick');
  ms = 35;
  emit('step');
  emit('pick');
  emit('lock');
  ms = 352;
  emit('step');
  emit('pick');
  emit('message');
  ms = 1400;
  emit('message');
  assert.deepEqual(played, ['pawnA', 'tap', 'pick', 'lock', 'pawnB', 'pick', 'tap']);
  for (const group of auditions)
    for (const [, cue] of group.events) {
      ms += 2000;
      emit(cue);
      assert.ok(cueGain[played.at(-1)] > 0 && cueGain[played.at(-1)] <= 1);
    }
});
