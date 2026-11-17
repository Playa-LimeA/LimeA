import { createContext } from 'react';
import type { ChatApi } from '../../../../../shared/contracts/chat.ts';
import type { CommandRuntimeApi } from '../../../../../shared/contracts/command-runtime.ts';
import {
  PROCESS_GROUP_POLICY_VERSION,
  type CommandRecord,
} from '../../../../../shared/contracts/commands.ts';
export const CommandUiContext = createContext<
  (Pick<ChatApi, 'listCommands' | 'controlCommand'> & CommandRuntimeApi) | null
>(null);

export function usesProcessGroupCleanup(
  record: Pick<CommandRecord, 'policyVersion'> | null | undefined,
): boolean {
  return record?.policyVersion === PROCESS_GROUP_POLICY_VERSION;
}
