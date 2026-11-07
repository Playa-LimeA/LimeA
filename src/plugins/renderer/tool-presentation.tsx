import { createContext, useEffect, useState, type ReactNode } from 'react';
import type {
  PluginManagementApi,
  PluginToolPresentation,
} from '../../shared/contracts/plugin-management';
import { subscribePluginsChanged } from './plugin-events';

export const PluginToolPresentationContext = createContext<
  ReadonlyMap<string, PluginToolPresentation>
>(new Map());

/** One catalog per UI, shared by live tools, history and subagents. Never loads plugin code. */
export function PluginToolPresentationProvider({
  services,
  children,
}: {
  services: PluginManagementApi;
  children: ReactNode;
}) {
  const [tools, setTools] = useState<ReadonlyMap<string, PluginToolPresentation>>(new Map());
  useEffect(() => {
    let disposed = false,
      request = 0;
    const refresh = () => {
      const current = ++request;
      void services
        .getPluginSettings()
        .then((settings) => {
          if (disposed || current !== request) return;
          setTools(
            new Map(
              settings.plugins.flatMap((plugin) =>
                (plugin.tools ?? []).map((tool) => [tool.name, tool] as const),
              ),
            ),
          );
        })
        .catch(() => {
          // Metadata is optional; execution and persisted results remain available on read failure.
          if (!disposed && current === request) setTools(new Map());
        });
    };
    const unsubscribe = subscribePluginsChanged(refresh);
    window.addEventListener('focus', refresh);
    refresh();
    return () => {
      disposed = true;
      unsubscribe();
      window.removeEventListener('focus', refresh);
    };
  }, [services]);
  return (
    <PluginToolPresentationContext.Provider value={tools}>
      {children}
    </PluginToolPresentationContext.Provider>
  );
}
