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
  refresh(): Promise<readonly PluginView[] | null>;
}>({ plugins: [], failed: false, refresh: async () => null });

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
  const latest = useRef<Promise<readonly PluginView[] | null> | null>(null);
  const refresh = useCallback(() => {
    // A concurrent focus or directory change can supersede a send check; return the newest result.
    const current: Promise<readonly PluginView[] | null> = services.getPluginSettings().then(
      (view) => {
        if (latest.current !== current) return latest.current;
        setPlugins(view.plugins);
        setFailed(false);
        return view.plugins;
      },
      () => {
        if (latest.current !== current) return latest.current;
        setPlugins([]);
        setFailed(true);
        return null;
      },
    );
    latest.current = current;
    return current;
  }, [services]);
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
      latest.current = null;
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
