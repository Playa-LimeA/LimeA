import { createInstance } from 'i18next';
import type { i18n } from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import {
  fallbackLanguage,
  resolveLanguage,
  resources,
  supportedLanguages,
} from '../../shared/i18n/resources';

export function createRendererI18n(): { instance: i18n; ready: Promise<void>; dispose(): void } {
  const instance = createInstance().use(LanguageDetector);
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
        lookupLocalStorage: 'limea.language',
        convertDetectedLanguage: resolveLanguage,
      },
    })
    .then(() => {
      syncDocumentLanguage();
    });

  return {
    instance,
    ready,
    dispose: () => instance.off('languageChanged', syncDocumentLanguage),
  };
}
