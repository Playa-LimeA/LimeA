import { z } from 'zod';
const id = z.string().min(1).max(128);
const base = { sessionId: id };
const target = { ...base, terminalId: id };
export const terminalRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), ...base }).strict(),
  z.object({ action: z.literal('shells') }).strict(),
  z.object({ action: z.literal('create'), ...target, shellId: id }).strict(),
  z
    .object({
      action: z.literal('read'),
      ...target,
      cursor: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ action: z.literal('write'), ...target, data: z.string().min(1).max(65536) }).strict(),
  z
    .object({
      action: z.literal('resize'),
      ...target,
      cols: z.number().int().min(2).max(240),
      rows: z.number().int().min(1).max(100),
    })
    .strict(),
  z.object({ action: z.literal('close'), ...target }).strict(),
  z.object({ action: z.literal('closeAll'), ...base }).strict(),
]);
export type TerminalRequest = z.infer<typeof terminalRequestSchema>;
export interface UserTerminal {
  terminalId: string;
  sessionId: string;
  title: string;
  cwd: string;
  status: 'starting' | 'running' | 'stopping' | 'exited' | 'interrupted' | 'failed' | 'closed';
  cols: number;
  rows: number;
  exitCode: number | null;
  createdAt: number;
  inputRevision: number;
  inputPending: boolean;
}
export interface TerminalRecord extends UserTerminal {
  screen: string;
}
export interface TerminalReply {
  terminals?: UserTerminal[];
  shells?: { id: string; name: string }[];
  terminal?: UserTerminal;
  output?: { data: string; cursor: number; reset: boolean };
}
export interface TerminalApi {
  terminalRequest(input: TerminalRequest): Promise<TerminalReply>;
}
