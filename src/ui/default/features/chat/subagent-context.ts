import { createContext } from 'react';
import type { AgentSnapshot } from '../../../../shared/contracts/subagents';

export const SubagentUiContext = createContext<{
  snapshot: AgentSnapshot;
  open: (taskId: string) => void;
} | null>(null);
