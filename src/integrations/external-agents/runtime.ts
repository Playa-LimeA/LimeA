import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ExternalWorkStore } from '../../application/ports/external-work-store.ts';
import type { ExternalExecutionContext } from '../../harness/core/run-types.ts';
import type { ExecutionOutcome } from '../../harness/core/run-outcome.ts';
import { verifiedWindowsNativeResource } from '../../infrastructure/commands/console-launcher.ts';
import {
  readWindowsAgentExit,
  startWindowsAgentProcess,
  WindowsAgentNotStartedError,
  WindowsAgentStartError,
} from '../../infrastructure/external-agents/windows-process.ts';
import type { ExternalAgentId } from '../../shared/contracts/external-agents.ts';
import type {
  ExternalTeamWorkSelection,
  ExternalWorkBinding,
} from '../../shared/contracts/team-work.ts';
import { runAcp } from './acp.ts';
import { createExternalAgentHostReader, isExternalAgentHostRestart } from './host-identity.ts';
import { runCodex } from './codex.ts';
import { runClaude } from './claude.ts';
import { startClaudeApproval } from './claude-approval.ts';
import {
  isApprovalSummaryDisplayable,
  type AgentProtocolTurn,
  type AgentProtocolResult,
} from './protocol-types.ts';
import {
  claudeExternalIdentity,
  type createExternalAgentSettings,
  type ExternalAgentProbe,
} from './settings.ts';

const argsByEngine: Record<ExternalAgentId, readonly string[]> = {
  deepseek: ['--profile', 'acp'],
  codex: ['app-server'],
  claude: [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
  ],
  antigravity: ['acp'],
  cursor: ['acp'],
  opencode: ['acp'],
  qwen: ['--acp'],
};

export function createExternalWorkRuntime(options: {
  store: ExternalWorkStore;
  settings: ReturnType<typeof createExternalAgentSettings>;
  probe: ExternalAgentProbe;
  controlDirectory: string;
  nativeResources: string;
}) {
  const { store, settings, controlDirectory, nativeResources } = options;
  const readHost = createExternalAgentHostReader();
  let recovery: Promise<void> | undefined;

  async function recoverClaims() {
    for (const claim of await store.listExternalRunClaims()) {
      try {
        const identity = claim.processIdentity
          ? (JSON.parse(claim.processIdentity) as NonNullable<
              Parameters<typeof readWindowsAgentExit>[2]
            >)
          : null;
        const receipt = identity
          ? await readWindowsAgentExit(controlDirectory, claim.generation, identity)
          : null;
        const scope = { runId: claim.runId, generation: claim.generation };
        if (receipt) {
          await store.recordExternalExit({ ...scope, evidence: 'tree-exited' });
        } else {
          const host = await readHost();
          if (host && isExternalAgentHostRestart(claim, host))
            await store.recordExternalExit({ ...scope, ...host, evidence: 'system-restarted' });
        }
      } catch {
        /* Retain the durable project claim unless retirement is verified. */
      }
    }
  }

  function recover() {
    return (recovery ??= recoverClaims());
  }

  return {
    recover,
    store,
    async prepare(input: {
      selection: ExternalTeamWorkSelection;
      binding: ExternalWorkBinding | null;
      workspaceId: string;
      workspaceRoot: string;
      projectRevision: number;
    }) {
      await recover().catch(() => undefined);
      await verifiedWindowsNativeResource(
        nativeResources,
        'external-agent-launch.exe',
        'external-agent-launch.json',
      );
      const engine = input.selection.agentId;
      const canonicalRoot = await realpath(input.workspaceRoot);
      const project = await stat(canonicalRoot, { bigint: true });
      if (!project.isDirectory()) throw new Error('external-agent-invalid-project');
      const projectKey =
        project.ino !== 0n
          ? 'win:' + project.dev.toString() + ':' + project.ino.toString()
          : canonicalRoot.toLowerCase();
      const registered = await settings.resolve(engine, input.selection.profileRevision);
      await mkdir(controlDirectory, { recursive: true });
      const savedSession = input.binding?.nativeSessionId ?? null;
      const savedAccount = input.binding?.accountId ?? null;
      const hash = (secret: string) =>
        createHash('sha256')
          .update(engine + ':' + secret)
          .digest('hex');
      const accountId =
        engine === 'deepseek' && registered.launch.env.DEEPSEEK_API_KEY
          ? hash(registered.launch.env.DEEPSEEK_API_KEY)
          : null;
      if (
        savedSession &&
        (!savedAccount || (engine !== 'codex' && engine !== 'claude' && accountId !== savedAccount))
      )
        throw new Error('external-agent-account-unconfirmed');

      return {
        projectKey,
        accountId,
        async execute(execution: ExternalExecutionContext): Promise<ExecutionOutcome> {
          const scope = { runId: execution.run.runId, generation: randomUUID() };
          const signal = execution.signal;
          const approvals = new Map<string, string>();
          let pendingActivities = Promise.resolve();
          let observedActivities = 0;
          const persist = async <T>(operation: () => Promise<T>): Promise<T> => {
            try {
              return await operation();
            } catch (error) {
              execution.storageUnconfirmed();
              throw error;
            }
          };
          if (execution.stopPending.aborted || signal.aborted) return { status: 'cancelled' };
          const host = await readHost();
          if (execution.stopPending.aborted || signal.aborted) return { status: 'cancelled' };
          if (!host)
            return { status: 'failed', errorCode: 'external-agent-host-evidence-unavailable' };
          if (!(await persist(() => store.claimExternalRun({ ...scope, ...host })))) {
            return signal.aborted
              ? { status: 'cancelled' }
              : { status: 'failed', errorCode: 'external-agent-project-busy' };
          }
          let process: Awaited<ReturnType<typeof startWindowsAgentProcess>> | undefined;
          let bridge: Awaited<ReturnType<typeof startClaudeApproval>> | undefined;
          let configPath: string | undefined;
          let active: AgentProtocolTurn | null = null;
          let nativeSessionId: string | null = null;
          let sessionAccountId = savedAccount ?? accountId;
          let launched = false;
          let launchExit: Awaited<ReturnType<typeof readWindowsAgentExit>> | null = null;
          let terminal: AgentProtocolResult = 'failed';
          let reportedTerminal = false;
          try {
            signal.throwIfAborted();
            const verified = await settings.resolve(engine, input.selection.profileRevision);
            const target = await stat(await realpath(input.workspaceRoot), { bigint: true });
            if (target.dev !== project.dev || target.ino !== project.ino)
              throw new Error('external-agent-project-changed');
            const args = [...verified.launch.prefix, ...argsByEngine[engine]];
            if (engine === 'claude') {
              const identity = await claudeExternalIdentity(
                verified.launch,
                controlDirectory,
                options.probe,
              );
              sessionAccountId = identity?.accountId ?? null;
              if (savedSession && sessionAccountId !== savedAccount)
                throw new Error('external-agent-account-changed');
              nativeSessionId = savedSession ?? randomUUID();
              bridge = await startClaudeApproval(() => active);
              await mkdir(controlDirectory, { recursive: true });
              configPath = join(controlDirectory, scope.generation + '-mcp.json');
              await writeFile(configPath, JSON.stringify(bridge.config), { flag: 'wx' });
              args.push(
                savedSession ? '--resume' : '--session-id',
                nativeSessionId,
                '--mcp-config',
                configPath,
                '--strict-mcp-config',
                '--permission-prompt-tool',
                'mcp__limea_permissions__approve',
              );
            }
            signal.throwIfAborted();
            launched = true;
            process = await startWindowsAgentProcess({
              executable: verified.launch.executable,
              args,
              cwd: canonicalRoot,
              env: verified.launch.env,
              controlDirectory,
              launchId: scope.generation,
              signal,
              nativeResources,
              async persistIdentity(identity) {
                const accepted = await persist(() =>
                  store.recordExternalProcess({
                    ...scope,
                    identity: JSON.stringify(identity),
                  }),
                );
                if (!accepted) throw new Error('external-agent-launch-revoked');
              },
            });
            process.stderr.resume();
            active = {
              permissionSignal: AbortSignal.any([
                execution.stopPending,
                signal,
                execution.integrityLost,
              ]),
              cwd: canonicalRoot,
              nativeSessionId: savedSession,
              accountId: sessionAccountId,
              content: execution.content,
              signal,
              output: process,
              text: execution.appendText,
              reasoning: execution.appendReasoning,
              activity(itemId, summary, status) {
                if (
                  ++observedActivities > 192 ||
                  itemId.length > 512 ||
                  summary.length > 512 ||
                  !isApprovalSummaryDisplayable(summary)
                )
                  return;
                pendingActivities = pendingActivities.then(async () => {
                  await persist(() =>
                    store.recordExternalActivity({ ...scope, itemId, summary, status }),
                  );
                });
                void pendingActivities.catch(() => undefined);
              },
              async session(id, account) {
                signal.throwIfAborted();
                if (execution.stopPending.aborted) throw new Error('external-agent-stop-pending');
                const accepted = await persist(() =>
                  store.recordExternalPrompt({
                    ...scope,
                    nativeSessionId: id,
                    ...(account !== undefined ? { accountId: account } : {}),
                  }),
                );
                if (!accepted) throw new Error('external-agent-prompt-revoked');
              },
              turn: (nativeTurnId) =>
                persist(() => store.recordExternalTurn({ ...scope, nativeTurnId })),
              async approval(requestId, kind, summary) {
                const waiting = AbortSignal.any([execution.stopPending, signal]);
                if (
                  waiting.aborted ||
                  approvals.has(requestId) ||
                  !isApprovalSummaryDisplayable(summary)
                )
                  return 'cancel';
                const expiresAt = Date.now() + 120_000;
                const digest = createHash('sha256')
                  .update(JSON.stringify([kind, summary]))
                  .digest('hex');
                const request = await persist(() =>
                  store.createExternalApproval({
                    ...scope,
                    requestId,
                    kind,
                    summary,
                    digest,
                    expiresAt,
                  }),
                );
                if (!request) return 'cancel';
                approvals.set(requestId, request.approvalId);
                while (!waiting.aborted && Date.now() < expiresAt) {
                  const decision = await persist(() =>
                    store.claimExternalApprovalResponse({
                      ...scope,
                      approvalId: request.approvalId,
                    }),
                  );
                  if (decision) return waiting.aborted ? 'cancel' : decision;
                  await delay(175, undefined, { signal: waiting }).catch(() => undefined);
                }
                await persist(() =>
                  store.settleExternalApproval({
                    ...scope,
                    approvalId: request.approvalId,
                    state: 'expired',
                  }),
                );
                return 'cancel';
              },
              async approvalResolved(requestId) {
                const approvalId = approvals.get(requestId);
                if (approvalId)
                  await persist(() =>
                    store.settleExternalApproval({ ...scope, approvalId, state: 'settled' }),
                  );
              },
            };
            const protocol =
              engine === 'codex'
                ? runCodex(active)
                : engine === 'claude' && nativeSessionId
                  ? runClaude(active, nativeSessionId)
                  : runAcp(engine, active);
            const observedProtocol = protocol.then(async (result) => {
              await pendingActivities;
              const accepted = await persist(() =>
                store.recordExternalTerminal({ ...scope, terminal: result }),
              );
              reportedTerminal = true;
              return accepted;
            });
            const supervised = process;
            const stop = () =>
              void delay(signal.reason === 'external-storage-unconfirmed' ? 0 : 1800)
                .then(() => supervised.stop())
                .catch(() => undefined);
            const emergencyStop = () => void supervised.stop().catch(() => undefined);
            execution.integrityLost.addEventListener('abort', emergencyStop, { once: true });
            if (execution.integrityLost.aborted) emergencyStop();
            signal.addEventListener('abort', stop, { once: true });
            if (signal.aborted) stop();
            try {
              terminal = await Promise.race([
                observedProtocol,
                // The process can close after sending its last message. Give stdio a chance to drain.
                supervised.exited
                  .then(() => delay(300))
                  .then(() => {
                    throw new Error('external-agent-no-terminal');
                  }),
              ]);
            } finally {
              signal.removeEventListener('abort', stop);
              execution.integrityLost.removeEventListener('abort', emergencyStop);
            }
          } catch (error) {
            if (error instanceof WindowsAgentNotStartedError) launched = false;
            if (error instanceof WindowsAgentStartError && error.exit.treeExited)
              launchExit = error.exit;
            terminal = signal.aborted ? 'cancelled' : 'failed';
          } finally {
            active = null;
            bridge?.close();
            if (configPath) await unlink(configPath).catch(() => undefined);
          }
          const exit = process ? await process.stop().catch(() => null) : launchExit;
          if (exit?.treeExited || !launched)
            await persist(() =>
              store.recordExternalExit({
                ...scope,
                evidence: exit?.treeExited ? 'tree-exited' : 'not-started',
              }),
            );
          else return { status: 'failed', errorCode: 'external-agent-exit-unconfirmed' };
          if (!reportedTerminal) {
            terminal = await persist(() => store.recordExternalTerminal({ ...scope, terminal }));
          }
          return terminal === 'completed'
            ? { status: 'completed' }
            : terminal === 'cancelled'
              ? { status: 'cancelled' }
              : { status: 'failed', errorCode: 'external-agent-run-failed' };
        },
      };
    },
  };
}
