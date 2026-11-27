import { useCallback, useLayoutEffect, useRef } from 'react';
import type { TeamOfficePanelContext, TeamOfficeSnapshot } from '@limea/plugin-api/browser';
import type { PluginPanelView } from '../../shared/contracts/plugin-panels';
import { PluginPanelSurface, type PanelContextFactory } from './panel-surface';

export function PluginTeamOfficePanel({
  panel,
  active,
  snapshot,
  onOpenMember,
}: {
  panel: PluginPanelView;
  active: boolean;
  snapshot: TeamOfficeSnapshot;
  onOpenMember: (characterId: string, signal: AbortSignal) => Promise<boolean>;
}) {
  const current = useRef({ snapshot, onOpenMember });
  const listeners = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    current.current = { snapshot, onOpenMember };
    for (const emit of listeners.current) {
      try {
        emit();
      } catch (error) {
        console.warn('办公室插件快照回调失败', error);
      }
    }
  }, [snapshot, onOpenMember]);
  const createContext = useCallback<PanelContextFactory<TeamOfficePanelContext>>(
    (environment, visible) => {
      const { signal } = environment;
      return {
        ...environment,
        subscribe(listener) {
          signal.throwIfAborted();
          let last: TeamOfficeSnapshot | undefined;
          const emit = () => {
            const next = current.current.snapshot;
            if (!visible() || last === next) return;
            last = next;
            listener(structuredClone(next));
          };
          const registered = listeners.current;
          registered.add(emit);
          // Register cleanup before the immediate callback: a failed mount must never leak data.
          const remove = () => {
            registered.delete(emit);
          };
          signal.addEventListener('abort', remove, { once: true });
          const unsubscribeVisibility = environment.onVisibilityChange((shown) => {
            if (shown) emit();
            else last = undefined;
          });
          return () => {
            signal.removeEventListener('abort', remove);
            remove();
            unsubscribeVisibility();
          };
        },
        async openMember(characterId) {
          const host = current.current;
          if (
            !visible() ||
            host.snapshot.rosterState !== 'ready' ||
            !host.snapshot.members.some((member) => member.characterId === characterId)
          )
            return false;
          return host.onOpenMember(characterId, signal);
        },
      };
    },
    [],
  );
  return <PluginPanelSurface panel={panel} active={active} createContext={createContext} />;
}
