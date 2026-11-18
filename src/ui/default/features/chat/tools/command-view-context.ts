import { createContext } from 'react';
import type { CommandRuntimeSnapshot } from '../../../../../shared/contracts/command-runtime';
import type { ToolRendererProps } from './types';

export const CommandRuntimeUiContext = createContext<{
  sessionId: string | null;
  snapshot: CommandRuntimeSnapshot;
} | null>(null);

export interface CommandNavigation {
  sessionId: string;
  executionId: string;
  requestId: string;
}
export const CommandNavigationContext = createContext<
  | (CommandNavigation & {
      messageId?: string;
      partId?: string;
      complete(): void;
      fail(): void;
    })
  | null
>(null);

/** Process execution identity differs from the tool-call identity for shell/job results. */
export function commandExecutionId(view: ToolRendererProps['view']): string {
  return view.result?.type === 'command' || view.result?.type === 'job'
    ? view.result.executionId
    : view.executionId;
}
