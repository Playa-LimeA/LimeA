import { createContext } from 'react';
import type { AgentSnapshot } from '../../../../shared/contracts/subagents';

export interface SubagentNavigation {
  sessionId: string;
  taskId: string | null;
  requestId: string;
}

export const SubagentUiContext = createContext<{
  snapshot: AgentSnapshot;
  open: (taskId: string) => void;
} | null>(null);
