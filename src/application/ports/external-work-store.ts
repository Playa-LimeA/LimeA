import type { ExternalAgentId } from '../../shared/contracts/external-agents.ts';
import type {
  ExternalStopDisposition,
  ExternalTerminal,
  ExternalWorkBinding,
} from '../../shared/contracts/team-work.ts';
export type { ExternalTerminal } from '../../shared/contracts/team-work.ts';

export interface ExternalRunScope {
  runId: string;
  generation: string;
}

export interface ExternalRunClaim extends ExternalRunScope {
  launchIntendedAt: number;
  processIdentity: string | null;
  stopRequested: boolean;
  hostId: string | null;
  bootedAt: number | null;
}

export type ExternalApprovalKind = 'command' | 'file' | 'network' | 'permission' | 'tool';
export type ExternalApprovalDecision = 'allow' | 'deny' | 'cancel';

export interface ExternalApprovalRequest extends ExternalRunScope {
  requestId: string;
  kind: ExternalApprovalKind;
  summary: string;
  digest: string;
  expiresAt: number;
}

export interface ExternalApproval extends ExternalApprovalRequest {
  approvalId: string;
  sessionId: string;
  state: 'pending' | 'decided' | 'responding' | 'settled' | 'unknown' | 'expired';
  decision: ExternalApprovalDecision | null;
}

export interface ExternalApprovalReview extends ExternalApproval {
  agentId: ExternalAgentId;
  workspaceRoot: string;
}

export interface ExternalActivity {
  id: string;
  summary: string;
  status: 'started' | 'completed' | 'failed';
}

export interface ExternalWorkStore {
  getExternalWorkBinding(sessionId: string): Promise<ExternalWorkBinding | null>;
  findExternalWorkRun(input: {
    sessionId: string;
    requestKey: string;
    content: string;
  }): Promise<string | null>;
  claimExternalRun(
    input: ExternalRunScope & { hostId?: string; bootedAt?: number },
  ): Promise<boolean>;
  listExternalRunClaims(): Promise<ExternalRunClaim[]>;
  recordExternalActivity(
    input: ExternalRunScope & {
      itemId: string;
      summary: string;
      status: ExternalActivity['status'];
    },
  ): Promise<boolean>;
  listExternalActivities(sessionId: string): Promise<ExternalActivity[]>;
  recordExternalProcess(input: ExternalRunScope & { identity: string }): Promise<boolean>;
  recordExternalPrompt(
    input: ExternalRunScope & {
      nativeSessionId: string;
      accountId?: string | null;
    },
  ): Promise<boolean>;
  recordExternalTurn(input: ExternalRunScope & { nativeTurnId: string }): Promise<void>;
  recordExternalTerminal(
    input: ExternalRunScope & { terminal: ExternalTerminal },
  ): Promise<ExternalTerminal>;
  recordExternalExit(
    input: ExternalRunScope &
      (
        | { evidence: 'tree-exited' | 'not-started' }
        | { evidence: 'system-restarted'; hostId: string; bootedAt: number }
      ),
  ): Promise<void>;
  requestExternalRunStop(runId: string): Promise<ExternalStopDisposition>;
  createExternalApproval(input: ExternalApprovalRequest): Promise<ExternalApproval | null>;
  listExternalApprovals(sessionId: string): Promise<ExternalApproval[]>;
  getExternalApproval(approvalId: string): Promise<ExternalApprovalReview | null>;
  decideExternalApproval(input: {
    approvalId: string;
    generation: string;
    digest: string;
    decision: ExternalApprovalDecision;
  }): Promise<ExternalApproval>;
  claimExternalApprovalResponse(
    input: ExternalRunScope & {
      approvalId: string;
    },
  ): Promise<ExternalApprovalDecision | null>;
  settleExternalApproval(
    input: ExternalRunScope & {
      approvalId: string;
      state: 'settled' | 'unknown' | 'expired';
    },
  ): Promise<void>;
}

export type SyncExternalWorkStore = {
  [K in keyof ExternalWorkStore]: (
    ...args: Parameters<ExternalWorkStore[K]>
  ) => Awaited<ReturnType<ExternalWorkStore[K]>>;
};
