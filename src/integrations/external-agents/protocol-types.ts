import type { Readable, Writable } from 'node:stream';
import type {
  ExternalApprovalKind,
  ExternalApprovalDecision,
  ExternalTerminal,
} from '../../application/ports/external-work-store.ts';

export interface AgentProtocolTurn {
  readonly cwd: string;
  readonly nativeSessionId: string | null;
  readonly accountId: string | null;
  readonly content: string;
  readonly signal: AbortSignal;
  readonly permissionSignal?: AbortSignal;
  readonly output: { stdin: Writable; stdout: Readable; stderr: Readable };
  session(id: string, accountId?: string | null): Promise<void>;
  turn(id: string): Promise<void>;
  text(value: string): void;
  activity?(itemId: string, summary: string, status: 'started' | 'completed' | 'failed'): void;
  reasoning(value: string): void;
  approval(
    requestId: string,
    kind: ExternalApprovalKind,
    summary: string,
  ): Promise<ExternalApprovalDecision>;
  approvalResolved(requestId: string): Promise<void>;
}

export function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 512)
    throw new Error('external-agent-invalid-session');
  return value;
}

export function isApprovalSummaryDisplayable(summary: string): boolean {
  return (
    summary.length > 0 &&
    summary.length <= 4000 &&
    !Array.from(summary).some((character) => {
      const code = character.charCodeAt(0);
      return (
        (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
        (code >= 127 && code <= 159) ||
        (code >= 0x200b && code <= 0x200f) ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2060 && code <= 0x206f) ||
        code === 0xfeff
      );
    }) &&
    !/(?:["']?(?:authorization|api[-_ ]?key|token|password|secret|cookie)["']?\s*[:=]|\bBearer\s+\S+|\bsk-(?:proj-)?[\da-z_-]{12,})/i.test(
      summary,
    )
  );
}

export type AgentProtocolResult = ExternalTerminal;
