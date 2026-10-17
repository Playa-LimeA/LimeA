import { createContext } from 'react';
import type { ChatApi } from '../../../../../shared/contracts/chat';
export const CommandUiContext = createContext<Pick<
  ChatApi,
  'listCommands' | 'controlCommand'
> | null>(null);
