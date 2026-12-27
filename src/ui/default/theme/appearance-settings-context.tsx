import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { DesktopApi } from '../../../shared/contracts/app';
import {
  DEFAULT_APPEARANCE_SETTINGS,
  type AppearanceSettings,
  type ProcessAnimation,
  type ProcessDensity,
} from '../../../shared/contracts/appearance';
import { applyAccentColor } from './accent-color';
import { applyMarkdownTypography } from './markdown-typography';
import { applyThemeColors } from './theme-colors';

interface AppearanceState {
  settings: AppearanceSettings | null;
  error: 'read' | 'save' | null;
  update: (
    change: (current: AppearanceSettings) => AppearanceSettings,
    immediate?: boolean,
  ) => void;
  flushSave: () => void;
  reload: () => void;
}

const AppearanceContext = createContext<AppearanceState | null>(null);
// 图标仅订阅风格切换，拖动排版滑块时无需重绘整个图标列表。
const ScrapbookContext = createContext(false);

export function useScrapbookTheme() {
  return useContext(ScrapbookContext);
}

function apply(settings: AppearanceSettings) {
  // 清除上一个主题的重点色覆盖，让手账使用样式表中的固定色。原值仍保存在设置中。
  applyAccentColor(settings.colorScheme === 'scrapbook' ? DEFAULT_APPEARANCE_SETTINGS : settings);
  applyThemeColors(settings);
  applyMarkdownTypography(settings.markdownTypography);
}

/** 菜单与各模式的设置页共用草稿及保存顺序，避免隐藏页面写回旧外观。 */
export function AppearanceSettingsProvider({
  services,
  children,
}: {
  services: Pick<DesktopApi, 'getAppearanceSettings' | 'saveAppearanceSettings'>;
  children: ReactNode;
}) {
  const [settings, setSettings] = useState<AppearanceSettings | null>(null);
  const [error, setError] = useState<AppearanceState['error']>(null);
  const currentRef = useRef<AppearanceSettings | null>(null);
  const savedRef = useRef<AppearanceSettings | null>(null);
  const savedRequestRef = useRef(0);
  const requestRef = useRef(0);
  const readRef = useRef(0);
  const mountedRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSave = useRef<{ settings: AppearanceSettings; requestId: number } | null>(null);

  const show = useCallback((next: AppearanceSettings) => {
    currentRef.current = next;
    apply(next);
    setSettings(next);
  }, []);

  const reload = useCallback(() => {
    const readId = ++readRef.current;
    setError(null);
    void services
      .getAppearanceSettings()
      .then((loaded) => {
        if (!mountedRef.current || readId !== readRef.current) return;
        savedRef.current = loaded;
        show(loaded);
      })
      .catch(() => {
        if (mountedRef.current && readId === readRef.current) setError('read');
      });
  }, [services, show]);

  useEffect(() => {
    mountedRef.current = true;
    reload();
    return () => {
      mountedRef.current = false;
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [reload]);

  const persist = useCallback(
    async (next: AppearanceSettings, requestId: number) => {
      try {
        const saved = await services.saveAppearanceSettings(next);
        if (!mountedRef.current) return;
        if (requestId >= savedRequestRef.current) {
          savedRef.current = saved;
          savedRequestRef.current = requestId;
        }
        if (requestId === requestRef.current) show(saved);
      } catch {
        if (!mountedRef.current || requestId !== requestRef.current) return;
        if (savedRef.current) show(savedRef.current);
        setError('save');
      }
    },
    [services, show],
  );

  const flushSave = useCallback(() => {
    const pending = pendingSave.current;
    if (!pending) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    pendingSave.current = null;
    void persist(pending.settings, pending.requestId);
  }, [persist]);

  const update = useCallback(
    (change: (current: AppearanceSettings) => AppearanceSettings, immediate = true) => {
      const current = currentRef.current;
      if (!current) return;
      const next = change(current);
      if (next === current) return;
      ++readRef.current;
      const requestId = ++requestRef.current;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = null;
      pendingSave.current = null;
      setError(null);
      show(next);
      if (immediate) {
        void persist(next, requestId);
      } else {
        pendingSave.current = { settings: next, requestId };
        saveTimer.current = setTimeout(() => {
          saveTimer.current = null;
          pendingSave.current = null;
          void persist(next, requestId);
        }, 400);
      }
    },
    [persist, show],
  );

  return (
    <AppearanceContext.Provider value={{ settings, error, update, flushSave, reload }}>
      <ScrapbookContext.Provider value={settings?.colorScheme === 'scrapbook'}>
        {children}
      </ScrapbookContext.Provider>
    </AppearanceContext.Provider>
  );
}

export function useAppearanceSettings(): AppearanceState {
  const state = useContext(AppearanceContext);
  if (!state) throw new Error('AppearanceSettingsProvider is required');
  return state;
}

/** 读取过程区展示方式；设置尚未读到或不在外观上下文内时用默认值，不阻塞消息渲染。 */
export function useProcessDensity(): ProcessDensity {
  return (
    useContext(AppearanceContext)?.settings?.processDensity ??
    DEFAULT_APPEARANCE_SETTINGS.processDensity
  );
}

export function useProcessAnimation(): ProcessAnimation {
  return (
    useContext(AppearanceContext)?.settings?.processAnimation ??
    DEFAULT_APPEARANCE_SETTINGS.processAnimation
  );
}
