import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_MODEL_ASSISTANCE_SETTINGS } from '../../shared/contracts/model-assistance.ts';
import { createModelAssistanceStore } from './model-assistance-store.ts';

const selected = {
  enabled: true,
  selection: { profileId: 'fast', offeringId: 'service/fast-model' },
  autoTitle: true,
  nextMessageSuggestions: false,
};

test('辅助设置语义变化取消旧快照，切回相同选择也不会恢复旧快照', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-assistance-'));
  const file = join(directory, 'model-assistance.json');
  const store = createModelAssistanceStore(file);
  t.after(async () => {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  assert.deepEqual(await store.get(), DEFAULT_MODEL_ASSISTANCE_SETTINGS);
  await store.save(selected);
  const old = await store.snapshot();
  await store.save(selected);
  assert.strictEqual((await store.snapshot()).signal, old.signal);
  await assert.rejects(store.save({ ...selected, apiKey: 'ignored' }));
  assert.equal(old.signal.aborted, false);

  const off = store.save({ ...selected, autoTitle: false });
  const middle = store.snapshot();
  const on = store.save(selected);
  await Promise.all([off, on]);
  assert.equal((await middle).settings.autoTitle, false);
  assert.equal((await middle).signal.aborted, true);
  assert.equal(old.signal.aborted, true);
  const current = await store.snapshot();
  assert.equal(current.signal.aborted, false);
  assert.deepEqual(await createModelAssistanceStore(file).get(), selected);
  await store.dispose();
  assert.equal(current.signal.aborted, true);
});

test('并行档案编辑只暂停相关模型，直到最后一次编辑释放', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-assistance-'));
  const store = createModelAssistanceStore(join(directory, 'model-assistance.json'));
  t.after(async () => {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  await store.save(selected);
  const before = await store.snapshot();
  await store.beginSelectionEdit('other', 'edit-a');
  assert.strictEqual((await store.snapshot()).signal, before.signal);

  await Promise.all([
    store.beginSelectionEdit('fast', 'edit-b'),
    store.beginSelectionEdit('fast', 'edit-c'),
  ]);
  assert.equal(before.signal.aborted, true);
  assert.equal((await store.snapshot()).signal.aborted, true);
  await store.endSelectionEdit('fast', 'edit-b');
  assert.equal((await store.snapshot()).signal.aborted, true);
  await store.endSelectionEdit('fast', 'edit-c');
  assert.equal((await store.snapshot()).signal.aborted, false);

  await store.save({ ...selected, selection: { ...selected.selection, profileId: 'other' } });
  assert.equal((await store.snapshot()).signal.aborted, true);
  await store.endSelectionEdit('other', 'edit-a');
  assert.equal((await store.snapshot()).signal.aborted, false);
});

test('关闭设置与标题提交按同一顺序生效', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-assistance-'));
  const store = createModelAssistanceStore(join(directory, 'model-assistance.json'));
  t.after(async () => {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  await store.save(selected);
  const { signal } = await store.snapshot();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<boolean>();
  const first = store.commitIfCurrent(signal, () => {
    started.resolve();
    return release.promise;
  });
  await started.promise;
  const closing = store.save({ ...selected, enabled: false });
  const stale = store.commitIfCurrent(signal, async () => assert.fail('关闭后提交了旧标题'));
  assert.equal(signal.aborted, false);
  release.resolve(true);
  assert.equal(await first, true);
  await closing;
  assert.equal(signal.aborted, true);
  assert.equal(await stale, false);
});

test('不同控制项并发更新时仅覆盖明确修改的字段', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-assistance-'));
  const file = join(directory, 'model-assistance.json');
  const store = createModelAssistanceStore(file);
  t.after(async () => {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  await store.save(selected);
  await assert.rejects(store.save({}));
  const selection = { profileId: 'other', offeringId: 'service/another-fast-model' };
  const closing = store.save({ enabled: false });
  const selecting = store.save({ selection });
  assert.deepEqual(await closing, { ...selected, enabled: false });
  assert.deepEqual(await selecting, { ...selected, enabled: false, selection });
  assert.deepEqual(await store.save({ selection: null }), {
    ...selected,
    enabled: false,
    selection: null,
  });
});

test('旧设置只读补默认关闭，建议开关的变更作废在途快照', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-assistance-'));
  const file = join(directory, 'model-assistance.json');
  const store = createModelAssistanceStore(file);
  t.after(async () => {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  const legacyText = JSON.stringify({
    enabled: selected.enabled,
    selection: selected.selection,
    autoTitle: selected.autoTitle,
  });
  await writeFile(file, legacyText, 'utf8');
  const old = await store.snapshot();
  assert.deepEqual(old.settings, selected);
  await store.save({ autoTitle: true });
  assert.equal(await readFile(file, 'utf8'), legacyText);
  assert.equal(old.signal.aborted, false);

  assert.deepEqual(await store.save({ nextMessageSuggestions: true }), {
    ...selected,
    nextMessageSuggestions: true,
  });
  assert.equal(old.signal.aborted, true);
  const enabled = await store.snapshot();
  assert.equal(enabled.settings.nextMessageSuggestions, true);
  assert.equal(enabled.signal.aborted, false);
  assert.equal((await store.save({ autoTitle: false })).nextMessageSuggestions, true);
  const beforeDisable = await store.snapshot();
  assert.equal((await store.save({ nextMessageSuggestions: false })).autoTitle, false);
  assert.equal(beforeDisable.signal.aborted, true);
});
