import assert from 'node:assert/strict';
import test from 'node:test';
import { createUiHost } from '../src/plugins/renderer/ui-host.ts';

test('替换界面先卸载旧插件，挂载失败后可以恢复', async () => {
  const events = [];
  const container = {
    replaceChildren() {
      events.push('clear');
    },
  };
  const services = { getAppInfo: async () => ({ name: 'LimeA' }) };
  const i18n = { t: (key) => key };
  const host = createUiHost(container, services, i18n);
  const plugin = (id) => ({
    id,
    mount(options) {
      assert.equal(options.services, services);
      assert.equal(options.container, container);
      assert.equal(options.i18n, i18n);
      events.push(`mount:${id}`);
      return () => {
        events.push(`unmount:${id}`);
      };
    },
  });

  try {
    await host.replace(plugin('first'));
    await host.replace(plugin('second'));
    assert.deepEqual(events, ['clear', 'mount:first', 'unmount:first', 'clear', 'mount:second']);

    await assert.rejects(
      host.replace({
        id: 'broken',
        mount() {
          throw new Error('mount failed');
        },
      }),
      /mount failed/,
    );
    await host.replace(plugin('recovered'));
  } finally {
    await host.dispose();
  }

  assert.equal(events.filter((event) => event === 'unmount:second').length, 1);
  assert.equal(events.filter((event) => event === 'unmount:recovered').length, 1);
  await assert.rejects(host.replace(plugin('after-dispose')), /errors.hostDisposed/);
});

test('并发的界面替换按顺序执行，重复清理不重复卸载', async () => {
  const events = [];
  const host = createUiHost(
    { replaceChildren() {} },
    { getAppInfo: async () => ({}) },
    { t: (key) => key },
  );
  const plugin = (id) => ({
    id,
    mount() {
      events.push(`mount:${id}`);
      return () => {
        events.push(`unmount:${id}`);
      };
    },
  });

  await Promise.all([host.replace(plugin('one')), host.replace(plugin('two'))]);
  await host.dispose();
  await host.dispose();
  assert.deepEqual(events, ['mount:one', 'unmount:one', 'mount:two', 'unmount:two']);
});
