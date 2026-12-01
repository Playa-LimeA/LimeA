import { createInstance } from 'i18next';
import type { i18n } from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import type { FirstLaunchState } from '../../shared/contracts/first-launch';
import {
  fallbackLanguage,
  resolveLanguage,
  resources,
  supportedLanguages,
} from '../../shared/i18n/resources';

const languageKey = 'limea.language';
const firstLaunchLanguageApplied = 'limea.firstLaunchLanguageApplied';

export async function applyFirstLaunchInterfaceLanguage(
  instance: i18n,
  state: FirstLaunchState,
): Promise<void> {
  if (state.status !== 'completed' || !state.interfaceLanguage) return;
  try {
    if (localStorage.getItem(firstLaunchLanguageApplied)) return;
  } catch {
    // 浏览器缓存不可用时仍尝试为当前窗口应用语言。
  }
  try {
    await instance.changeLanguage(state.interfaceLanguage);
    if (localStorage.getItem(languageKey) === state.interfaceLanguage)
      localStorage.setItem(firstLaunchLanguageApplied, '1');
  } catch {
    // 主进程保留选择，下次启动可以再导入。
  }
}

export function createRendererI18n(): { instance: i18n; ready: Promise<void>; dispose(): void } {
  const detector = new LanguageDetector();
  const cacheUserLanguage = detector.cacheUserLanguage.bind(detector);
  detector.cacheUserLanguage = (...args) => {
    try {
      cacheUserLanguage(...args);
    } catch {
      // 缓存写入失败时，i18next 仍可更新当前窗口。
    }
  };
  const instance = createInstance().use(detector);
  const syncDocumentLanguage = (): void => {
    document.documentElement.lang = instance.resolvedLanguage ?? fallbackLanguage;
  };

  instance.on('languageChanged', syncDocumentLanguage);
  const ready = instance
    .init({
      resources,
      defaultNS: 'shell',
      fallbackLng: fallbackLanguage,
      supportedLngs: [...supportedLanguages],
      load: 'currentOnly',
      initAsync: false,
      returnNull: false,
      interpolation: { escapeValue: false },
      detection: {
        order: ['localStorage', 'navigator'],
        caches: ['localStorage'],
        lookupLocalStorage: languageKey,
        convertDetectedLanguage: resolveLanguage,
      },
    })
    .then(async () => {
      syncDocumentLanguage();
      const state = await window.limea?.getFirstLaunchState?.().catch(() => undefined);
      if (state) await applyFirstLaunchInterfaceLanguage(instance, state);
    });

  return {
    instance,
    ready,
    dispose: () => instance.off('languageChanged', syncDocumentLanguage),
  };
}
