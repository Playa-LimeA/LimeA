import { Context } from '@deepseek-ai/cordis';
import type { Fiber } from '@deepseek-ai/cordis';
import type { DesktopApi } from '../../shared/contracts/app';
import type { UiPlugin } from './ui-plugin';
import type { i18n } from 'i18next';

export function createUiHost(container: HTMLElement, services: DesktopApi, i18n: i18n) {
  const context = new Context();
  let active: Fiber | undefined;
  let disposed = false;
  let pending: Promise<void> = Promise.resolve();

  const replace = (plugin: UiPlugin): Promise<void> => {
    const replacement = pending.then(async () => {
      if (disposed) throw new Error(i18n.t('errors.hostDisposed'));
      await active?.dispose();
      active = undefined;
      container.replaceChildren();

      const fiber = context.plugin({
        name: plugin.id,
        apply(ctx) {
          ctx.effect(() => plugin.mount({ container, services, i18n }), `mount ${plugin.id}`);
        },
      });
      active = fiber;
      try {
        await fiber;
      } catch (error) {
        await fiber.dispose();
        active = undefined;
        container.replaceChildren();
        throw error;
      }
    });
    // 一次失败不阻止后续换回可用界面。
    pending = replacement.catch(() => {});
    return replacement;
  };

  const dispose = async (): Promise<void> => {
    disposed = true;
    await pending;
    await context.fiber.dispose();
    active = undefined;
    container.replaceChildren();
  };

  return { replace, dispose };
}
