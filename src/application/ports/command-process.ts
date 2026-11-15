import type { Readable } from 'node:stream';
import type { CommandRecord, CommandScope } from '../../shared/contracts/commands.ts';

export interface CommandProcess {
  pid: number;
  startedAt: number;
  identity: string;
  environment?: CommandRecord['environment'] | undefined;
  stdout: Readable;
  stderr: Readable;
  ended: Promise<{ exitCode: number | null; treeExited: boolean; reason?: string }>;
  stop(): Promise<void>;
  cleanup(): Promise<boolean>;
}
export interface CommandProcessDriver {
  describe?(
    mode: CommandRecord['permissionMode'],
  ): Pick<CommandRecord, 'policyVersion' | 'environment'>;
  availability?(
    mode: CommandRecord['permissionMode'],
    shell?: CommandRecord['shell'],
  ): string | null;
  /** 受限档位能否使用域名授权；不能时返回原因，在请求授权前报错。 */
  domainAvailability?(mode: CommandRecord['permissionMode']): string | null;
  reconcile?(record: CommandRecord): Promise<{
    exitCode: number | null;
    treeExited: boolean;
    cleanupVerified: boolean;
    reason?: string;
    pid?: number;
    startedAt?: number;
    environment?: CommandRecord['environment'];
    recovery?: CommandRecord['recovery'];
  } | null>;
  start(record: CommandRecord, scope: CommandScope): Promise<CommandProcess>;
}
