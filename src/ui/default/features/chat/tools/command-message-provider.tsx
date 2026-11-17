import type { ReactNode, ContextType } from 'react';
import type { CommandRuntimeSnapshot } from '../../../../../shared/contracts/command-runtime';
import { CommandRuntimeUiContext, CommandNavigationContext } from './command-view-context';

export function CommandMessageProvider({
  sessionId,
  snapshot,
  navigation,
  children,
}: {
  sessionId: string | null;
  snapshot: CommandRuntimeSnapshot;
  navigation: ContextType<typeof CommandNavigationContext>;
  children: ReactNode;
}) {
  return (
    <CommandRuntimeUiContext.Provider value={{ sessionId, snapshot }}>
      <CommandNavigationContext.Provider value={navigation}>
        {children}
      </CommandNavigationContext.Provider>
    </CommandRuntimeUiContext.Provider>
  );
}
