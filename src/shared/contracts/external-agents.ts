import { z } from 'zod';

export const externalAgentIdSchema = z.enum([
  'deepseek',
  'codex',
  'claude',
  'antigravity',
  'cursor',
  'opencode',
  'qwen',
]);
export type ExternalAgentId = z.infer<typeof externalAgentIdSchema>;

export const EXTERNAL_AGENTS = [
  { id: 'deepseek', name: 'DeepSeek Harness' },
  { id: 'codex', name: 'Codex' },
  { id: 'claude', name: 'Claude Code' },
  { id: 'antigravity', name: 'Google Antigravity' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'qwen', name: 'Qwen Code' },
] as const satisfies readonly { id: ExternalAgentId; name: string }[];

export interface ExternalAgentStatus {
  engine: ExternalAgentId;
  executable: string | null;
  version: string | null;
  availability: 'unchecked' | 'missing' | 'available' | 'unsupported' | 'failed';
  authentication: 'unknown' | 'signed-in' | 'signed-out';
  configured: boolean;
}

export interface ExternalWorkState {
  agentId: ExternalAgentId;
  canResume: boolean;
  approvals: { id: string; summary: string; kind: string }[];
  activities?: { id: string; summary: string; status: 'started' | 'completed' | 'failed' }[];
}

export interface ExternalAgentsApi {
  getExternalWorkState(sessionId: string): Promise<ExternalWorkState | null>;
  reviewExternalWorkApproval(id: string): Promise<void>;
  getExternalAgents(): Promise<ExternalAgentStatus[]>;
  chooseExternalAgentExecutable(engine: ExternalAgentId): Promise<ExternalAgentStatus | null>;
  refreshExternalAgent(engine: ExternalAgentId): Promise<ExternalAgentStatus>;
  clearExternalAgentExecutable(engine: ExternalAgentId): Promise<ExternalAgentStatus>;
  getTeamWorkAgent(characterId: string): Promise<ExternalAgentId | null>;
  setTeamWorkAgent(input: {
    characterId: string;
    agentId: ExternalAgentId | null;
  }): Promise<ExternalAgentId | null>;
}
