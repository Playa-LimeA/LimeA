import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { CommandError } from '../../../shared/contracts/commands.ts';
import {
  Win32AclError,
  createWriteRestrictedToken,
  ephemeralWriteSid,
  grantDirectoryWrite,
  loadWin32Bindings,
  queryJobActiveProcesses,
  readProcessExitCode,
  revokeDirectoryWrite,
  spawnRestrictedInJob,
  terminateJobTree,
  workspaceWriteSid,
  type GrantRecord,
  type NativePtr,
  type SpawnedRestrictedProcess,
  type Win32Bindings,
} from './win32-acl.ts';
import {
  windowsAclCommandLine,
  windowsAclFailureSchema,
  windowsAclPlanSchema,
  type WindowsAclFailure,
} from './windows-acl-plan.ts';

function toFailure(error: unknown, stage: WindowsAclFailure['stage']): WindowsAclFailure {
  if (error instanceof Win32AclError) {
    return windowsAclFailureSchema.parse({
      stage,
      category: error.code,
      operation: error.operation,
      nativeCode: String(error.nativeCode),
    });
  }
  const code =
    error instanceof CommandError && /^[a-zA-Z_]{1,64}$/.test(error.code)
      ? error.code
      : 'SANDBOX_EXECUTION_FAILED';
  return windowsAclFailureSchema.parse({ stage, category: code });
}

/** 受信任辅助进程：仅向 stderr 输出诊断，stdout 专供受限子进程继承并由父进程过滤帧。 */
async function main() {
  const planPath = process.argv[2];
  if (!planPath || !isAbsolute(planPath)) throw new Error('Invalid command plan');
  const plan = windowsAclPlanSchema.parse(JSON.parse(await readFile(planPath, 'utf8')));
  const statusPath = join(dirname(planPath), `${plan.executionId}.json`);

  let stop = false;
  let stopReason = '';
  let awaitingStart = false;
  const startGate = Promise.withResolvers<void>();
  let attempted = false;
  let startedAt = 0;
  let pid = 0;
  let writeQueue = Promise.resolve();

  const save = (value: object) => {
    const task = writeQueue.then(async () => {
      const temporary = `${statusPath}.tmp`;
      await writeFile(
        temporary,
        JSON.stringify({
          ...value,
          executionId: plan.executionId,
          logVersion: plan.logVersion,
          startedAt,
          pid,
        }),
        { mode: 0o600 },
      );
      await rename(temporary, statusPath);
    });
    writeQueue = task.catch(() => {});
    return task;
  };

  const requestStop = (reason = '') => {
    stop = true;
    if (reason && !stopReason) stopReason = reason;
    startGate.resolve();
  };

  const controls = createInterface({ input: process.stdin });
  controls.on('line', (line) => {
    if (line === 'start' && awaitingStart && !stop) {
      awaitingStart = false;
      startGate.resolve();
    } else requestStop();
  });
  controls.on('close', () => requestStop());
  process.on('SIGTERM', () => requestStop());

  let api: Win32Bindings | undefined;
  let restrictedToken: NativePtr = null;
  let spawned: SpawnedRestrictedProcess | undefined;
  let tempDir: string | undefined;
  const revocableGrants: GrantRecord[] = [];
  let finished: { exitCode: number | null; timedOut: boolean } | undefined;
  let failureCode: string | undefined;
  let stage: WindowsAclFailure['stage'] = 'runtime';
  let diagnostic: WindowsAclFailure | undefined;
  let cleanupDiagnostic: WindowsAclFailure | undefined;
  let clean = true;

  try {
    api = loadWin32Bindings();
    if (stop) throw new CommandError('COMMAND_CANCELLED');

    if (plan.awaitSkillStart) {
      awaitingStart = true;
      await save({ phase: 'ready' });
      await startGate.promise;
      if (stop) throw new CommandError('COMMAND_CANCELLED');
    }

    stage = 'acl';
    tempDir = join(plan.tempRoot, plan.executionId);
    await mkdir(tempDir, { recursive: true });
    const tempSid = ephemeralWriteSid();
    // 改写自身 TEMP/TMP 供 CreateProcessAsUserW(lpEnvironment=NULL) 继承。
    process.env['TEMP'] = tempDir;
    process.env['TMP'] = tempDir;

    const writeSids: string[] = [];
    for (const root of plan.standingWritePaths) {
      const sid = workspaceWriteSid(root);
      grantDirectoryWrite(api, plan.lockDirectory, root, sid, true);
      writeSids.push(sid);
    }
    for (const extra of plan.ephemeralWritePaths) {
      const sid = ephemeralWriteSid();
      const grant = grantDirectoryWrite(api, plan.lockDirectory, extra, sid, false);
      revocableGrants.push(grant);
      writeSids.push(sid);
    }
    const tempGrant = grantDirectoryWrite(api, plan.lockDirectory, tempDir, tempSid, false);
    revocableGrants.push(tempGrant);
    writeSids.push(tempSid);

    if (stop) throw new CommandError('COMMAND_CANCELLED');

    stage = 'token';
    restrictedToken = createWriteRestrictedToken(api, writeSids, tempSid);
    if (stop) throw new CommandError('COMMAND_CANCELLED');

    stage = 'spawn';
    attempted = true;
    startedAt = Date.now();
    const { applicationName, commandLine } = windowsAclCommandLine(plan);
    spawned = spawnRestrictedInJob(api, restrictedToken, {
      applicationName,
      commandLine,
      cwd: plan.cwd,
    });
    pid = spawned.pid;

    stage = 'execution';
    await save({ phase: 'running' });

    const deadlineAt = plan.timeoutMs === null ? null : Date.now() + plan.timeoutMs;
    let stopping = false;
    let stopStartedAt = 0;
    for (;;) {
      const active = queryJobActiveProcesses(api, spawned.jobHandle);
      if (active === 0) break;
      if (deadlineAt !== null && Date.now() >= deadlineAt) requestStop('timeout');
      if (stop && !stopping) {
        stage = 'job';
        terminateJobTree(api, spawned.jobHandle);
        stopping = true;
        stopStartedAt = Date.now();
      }
      if (stopping && Date.now() - stopStartedAt > 10_000) {
        clean = false;
        throw new CommandError('JOB_CLEANUP_UNCONFIRMED', '受限进程树未在期限内退出');
      }
      await delay(20);
    }
    const exitCode = readProcessExitCode(api, spawned.processHandle);
    finished = { exitCode, timedOut: stopReason === 'timeout' };
  } catch (error) {
    diagnostic = toFailure(error, stage);
    if (spawned && api) {
      try {
        terminateJobTree(api, spawned.jobHandle);
        const waitStart = Date.now();
        while (queryJobActiveProcesses(api, spawned.jobHandle) > 0) {
          if (Date.now() - waitStart > 10_000) {
            clean = false;
            break;
          }
          await delay(20);
        }
        if (clean) {
          const exitCode = readProcessExitCode(api, spawned.processHandle);
          finished = { exitCode, timedOut: stopReason === 'timeout' };
        }
      } catch (cleanupError) {
        cleanupDiagnostic = toFailure(cleanupError, 'cleanup');
        clean = false;
      }
    } else if (attempted) {
      clean = false;
    }
    failureCode = error instanceof CommandError ? error.code : 'SANDBOX_EXECUTION_FAILED';
    process.stderr.write(`[LimeA windows-acl] ${JSON.stringify(diagnostic)}\n`);
  } finally {
    if (spawned) {
      try {
        spawned.dispose();
      } catch {
        clean = false;
      }
    }
    if (api && restrictedToken) {
      try {
        api.closeHandle(restrictedToken);
      } catch {}
    }
    if (api) {
      for (const grant of revocableGrants.reverse()) {
        try {
          revokeDirectoryWrite(api, plan.lockDirectory, grant);
        } catch (cleanupError) {
          cleanupDiagnostic ??= toFailure(cleanupError, 'cleanup');
          clean = false;
        }
      }
    }
    if (tempDir) {
      try {
        await rm(tempDir, { recursive: true, force: true });
      } catch (cleanupError) {
        cleanupDiagnostic ??= toFailure(cleanupError, 'cleanup');
        clean = false;
      }
    }
    if (finished) {
      await save({
        phase: 'finished',
        verified: clean,
        exitCode: finished.exitCode,
        reason: failureCode ?? (finished.timedOut ? 'timeout' : ''),
        ...(diagnostic ? { diagnostic } : {}),
        ...(cleanupDiagnostic ? { cleanupDiagnostic } : {}),
      });
    } else {
      await save({
        phase: 'failed',
        code: failureCode ?? 'SANDBOX_EXECUTION_FAILED',
        ...(spawned ? { started: true } : attempted ? {} : { started: false }),
        verified: !attempted && clean,
        ...(diagnostic ? { diagnostic } : {}),
        ...(cleanupDiagnostic ? { cleanupDiagnostic } : {}),
      });
    }
    await writeQueue;
    controls.close();
    process.stdin.destroy();
    await unlink(planPath).catch(() => {});
  }
}

void main().catch(() => {
  process.stderr.write('[LimeA windows-acl] HOST_FAILED\n');
  process.exitCode = 125;
});
