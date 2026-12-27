import { useSyncExternalStore } from 'react';
import type { ColorScheme } from '../../../shared/contracts/appearance';

function subscribe(listener: () => void): () => void {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-scrapbook', 'style'],
  });
  return () => observer.disconnect();
}

export function currentColorScheme(): ColorScheme {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
    ? 'light'
    : 'dark';
}

export function useColorScheme(): ColorScheme {
  return useSyncExternalStore(subscribe, currentColorScheme, () => 'dark');
}

// 第三方组件需要真实颜色时，根元素的覆盖变量也是缓存键的一部分。
export function useThemeSnapshot(): string {
  return useSyncExternalStore(
    subscribe,
    () => {
      const root = document.documentElement;
      return `${root.dataset.scrapbook ? 'scrapbook' : currentColorScheme()}:${root.getAttribute('style') ?? ''}`;
    },
    () => 'dark:',
  );
}
