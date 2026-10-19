import assert from 'node:assert/strict';
import test from 'node:test';
import type { i18n as I18n } from 'i18next';
import type { AppInfo, DesktopApi } from '../../shared/contracts/app.ts';
import type { UiPlugin } from './ui-plugin.ts';
import { createUiHost } from './ui-host.ts';

// 宿主面向真实 DOM 和完整桥接接口，测试只用到 replaceChildren、getAppInfo 和 t。
function createContainer(onClear: () => void): HTMLElement {
  return { replaceChildren: onClear } as unknown as HTMLElement;
}

function createServices(appInfo: Partial<AppInfo>): DesktopApi {
  return { getAppInfo: async () => appInfo as AppInfo } as unknown as DesktopApi;
}

const createI18n = (): I18n => ({ t: (key: string) => key }) as unknown as I18n;

test('替换界面先卸载旧插件，挂载失败后可以恢复', async () => {
  const events: string[] = [];
  const container = createContainer(() => {
    events.push('clear');
  });
  const services = createServices({ name: 'LimeA' });
  const i18n = createI18n();
  const host = createUiHost(container, services, i18n);
  const plugin = (id: string): UiPlugin => ({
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
  const events: string[] = [];
  const host = createUiHost(
    createContainer(() => {}),
    createServices({}),
    createI18n(),
  );
  const plugin = (id: string): UiPlugin => ({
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
