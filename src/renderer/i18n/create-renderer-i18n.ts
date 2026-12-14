import { createInstance } from 'i18next';
import type { i18n } from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import type { FirstLaunchState } from '../../shared/contracts/first-launch';
import type { InterfaceLanguage } from '../../shared/contracts/interface-language';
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

export type RendererSurface = 'workspace' | 'first-launch' | 'game-center';

/** 主进程以 `?surface=` 区分引导窗口和游戏中心窗口，其余入口为工作区主窗口。 */
export function readRendererSurface(): RendererSurface {
  const surface = new URLSearchParams(window.location.search).get('surface');
  return surface === 'first-launch' || surface === 'game-center' ? surface : 'workspace';
}

/** 首次配置引导窗口由主进程以 `?surface=first-launch` 打开。 */
export function isFirstLaunchSurface(): boolean {
  return readRendererSurface() === 'first-launch';
}

function readStoredLanguage(): string | null {
  try {
    return localStorage.getItem(languageKey);
  } catch {
    return null;
  }
}

/**
 * 引导窗口在没有已选语言时跟随系统语言。必须在 i18next 初始化前读取：
 * 语言检测器初始化时会把检测结果写入 `limea.language`，之后就无法区分“用户已选”。
 */
async function readFirstLaunchLanguage(): Promise<InterfaceLanguage | undefined> {
  if (!isFirstLaunchSurface() || readStoredLanguage()) return undefined;
  return window.limea?.getSystemLanguage?.().catch(() => undefined);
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
  const ready = readFirstLaunchLanguage()
    .then((systemLanguage) =>
      instance.init({
        ...(systemLanguage ? { lng: systemLanguage } : {}),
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
      }),
    )
    .then(async () => {
      syncDocumentLanguage();
      // 游戏中心窗口没有首次配置状态的读取权限，跟随本地保存的语言即可，不发这个请求。
      if (readRendererSurface() === 'game-center') return;
      const state = await window.limea?.getFirstLaunchState?.().catch(() => undefined);
      if (state) await applyFirstLaunchInterfaceLanguage(instance, state);
    });

  return {
    instance,
    ready,
    dispose: () => instance.off('languageChanged', syncDocumentLanguage),
  };
}
