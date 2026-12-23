import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  PluginManagementApi,
  PluginSettingsView,
  PluginSubmission,
  PluginToolPresentation,
  PluginView,
} from '../../shared/contracts/plugin-management';
import { subscribePluginsChanged } from './plugin-events';

export const PluginToolPresentationContext = createContext<
  ReadonlyMap<string, PluginToolPresentation>
>(new Map());

export const PluginCatalogContext = createContext<{
  plugins: readonly PluginView[];
  failed: boolean;
  refresh(
    submission?: PluginSubmission,
    onChecked?: (plugins: readonly PluginView[]) => void,
  ): Promise<void>;
}>({ plugins: [], failed: false, refresh: async () => {} });

/** One catalog per UI, shared by live tools, history and subagents. Never loads plugin code. */
export function PluginToolPresentationProvider({
  services,
  children,
}: {
  services: PluginManagementApi;
  children: ReactNode;
}) {
  const [plugins, setPlugins] = useState<PluginView[]>([]);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);
  const refresh = useCallback(
    async (submission?: PluginSubmission, onChecked?: (plugins: readonly PluginView[]) => void) => {
      const current = ++latest.current;
      const apply = (view: PluginSettingsView) => {
        // 新的目录读取取代旧检查时，旧回调不能借用新的读取结果发送。
        if (latest.current !== current) return;
        setPlugins(view.plugins);
        setFailed(false);
        onChecked?.(view.plugins);
      };
      try {
        if (submission) await services.checkPluginSubmission(submission, apply);
        else apply(await services.getPluginSettings());
      } catch {
        if (latest.current !== current) return;
        setPlugins([]);
        setFailed(true);
      }
    },
    [services],
  );
  const tools = useMemo(
    () =>
      new Map(
        plugins.flatMap((plugin) => (plugin.tools ?? []).map((tool) => [tool.name, tool] as const)),
      ),
    [plugins],
  );
  const catalog = useMemo(() => ({ plugins, failed, refresh }), [plugins, failed, refresh]);
  useEffect(() => {
    const onChange = () => void refresh();
    const unsubscribe = subscribePluginsChanged(onChange);
    window.addEventListener('focus', onChange);
    onChange();
    return () => {
      latest.current++;
      unsubscribe();
      window.removeEventListener('focus', onChange);
    };
  }, [refresh]);
  return (
    <PluginCatalogContext.Provider value={catalog}>
      <PluginToolPresentationContext.Provider value={tools}>
        {children}
      </PluginToolPresentationContext.Provider>
    </PluginCatalogContext.Provider>
  );
}
