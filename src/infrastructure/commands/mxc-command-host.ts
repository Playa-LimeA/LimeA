import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { dirname, join, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { SandboxManager } from '@anthropic-ai/sandbox-runtime';
import type { MxcSdk } from '../sandbox/mxc-runtime.ts';
import { loadMxcRuntime } from '../sandbox/mxc-runtime.ts';
import { mxcPlanSchema, mxcRequest } from './mxc-plan.ts';
import { EnvironmentFrame } from './environment-frame.ts';
import { CommandError, type CommandRecord } from '../../shared/contracts/commands.ts';
import { mxcFailure, type MxcFailure } from './mxc-failure.ts';
import { consoleLauncher } from './console-launcher.ts';

/** 受信任辅助进程持有原生句柄；父进程关闭控制管道时停止并记录清理结果。 */
async function main() {
  const planPath = process.argv[2];
  if (!planPath || !isAbsolute(planPath)) throw new Error('Invalid command plan');
  const plan = mxcPlanSchema.parse(JSON.parse(await readFile(planPath, 'utf8')));
  const statusPath = join(dirname(planPath), plan.executionId + '.json');
  const nonce = randomBytes(16).toString('hex');
  let processHandle: Awaited<ReturnType<MxcSdk['spawn']>> | undefined;
  let stop = false,
    attempted = false,
    proxyStarted = false;
  let awaitingStart = false;
  const start = Promise.withResolvers<void>();
  let startedAt = 0,
    pid = 0;
  let writeQueue = Promise.resolve();
  let environment: CommandRecord['environment'] = {
    path: null,
    account: 'mxc-base-container:current-user',
    profile:
      plan.shell.dialect === 'cmd' || plan.shell.args.includes('-NoProfile')
        ? 'disabled'
        : 'enabled',
    profileObserved: 'unknown',
  };
  const save = (value: object) => {
    const task = writeQueue.then(async () => {
      const temporary = statusPath + '.tmp';
      await writeFile(
        temporary,
        JSON.stringify({
          ...value,
          executionId: plan.executionId,
          logVersion: plan.logVersion,
          startedAt,
          pid,
          environment,
        }),
        { mode: 0o600 },
      );
      await rename(temporary, statusPath);
    });
    writeQueue = task.catch(() => {});
    return task;
  };
  const stopNow = () => {
    stop = true;
    start.resolve();
    try {
      processHandle?.kill();
    } catch {}
  };
  const controls = createInterface({ input: process.stdin });
  controls.on('line', (line) => {
    if (line === 'start' && awaitingStart && !stop) {
      awaitingStart = false;
      start.resolve();
    } else stopNow();
  });
  controls.on('close', stopNow);
  process.on('SIGTERM', stopNow);
  let finished: { exitCode: number; timedOut: boolean } | undefined;
  let failureCode: string | undefined;
  let stage: MxcFailure['stage'] = 'runtime';
  let diagnostic: MxcFailure | undefined;
  let cleanupDiagnostic: MxcFailure | undefined;
  let clean = true;
  try {
    if (
      plan.shell.dialect === 'cmd' &&
      plan.consoleLauncher !== (await consoleLauncher(join(plan.resources, '..', 'command-native')))
    )
      throw new CommandError('COMMAND_NATIVE_RESOURCES_INVALID');
    const sdk = await loadMxcRuntime(plan.resources);
    if (stop) throw new CommandError('COMMAND_CANCELLED');
    proxyStarted = true;
    stage = 'proxy';
    await SandboxManager.initialize({
      filesystem: { disabled: true, denyRead: [], allowWrite: [], denyWrite: [] },
      network: { allowedDomains: plan.domains, deniedDomains: [], strictAllowlist: true },
      windows: { srtWin: { path: plan.srtHelper } },
    });
    if (stop) throw new CommandError('COMMAND_CANCELLED');
    const proxyUrl = `http://srt:${SandboxManager.getProxyAuthToken()}@127.0.0.1:${SandboxManager.getProxyPort()}`;
    const request = mxcRequest(plan, proxyUrl, nonce);
    stage = 'probe';
    const facts = sdk.probe(request);
    if (facts.error || facts.tier !== 'base-container' || facts.needsDaclAugmentation)
      throw new CommandError('SANDBOX_PLATFORM_UNSUPPORTED');
    if (plan.awaitSkillStart) {
      awaitingStart = true;
      await save({ phase: 'ready' });
      await start.promise;
      if (stop) throw new CommandError('COMMAND_CANCELLED');
    }
    attempted = true;
    stage = 'spawn';
    startedAt = Date.now();
    processHandle = await sdk.spawn(request, { telemetry: { enabled: false } });
    pid = processHandle.id;
    stage = 'execution';
    processHandle.standardInput?.end();
    const stdout = processHandle.standardOutput,
      stderr = processHandle.standardError;
    if (!stdout || !stderr) throw new CommandError('SPAWN_UNCONFIRMED');
    const filter = new EnvironmentFrame(nonce, (value) => {
      environment = {
        ...environment,
        path: value.path,
        account: 'mxc-base-container:' + value.account,
      };
      void save({ phase: 'running' }).catch(stopNow);
    });
    const outputs = [
      pipeline(stdout, filter, process.stdout, { end: false }),
      pipeline(stderr, process.stderr, { end: false }),
    ];
    for (const output of outputs) void output.catch(stopNow);
    // 启动事实不等待用户配置结束；有效环境可由稍后的帧补充。
    await save({ phase: 'running' });
    if (stop) stopNow();
    finished = await processHandle.wait();
    await Promise.all(outputs);
    clean = processHandle.warnings.length === 0;
  } catch (error) {
    diagnostic = mxcFailure(error, stage);
    if (processHandle) {
      stopNow();
      try {
        finished = await processHandle.wait();
        clean = processHandle.warnings.length === 0;
      } catch (cleanupError) {
        cleanupDiagnostic = mxcFailure(cleanupError, 'cleanup');
        clean = false;
      }
    } else if (attempted) clean = false;
    const code = error instanceof CommandError ? error.code : 'SANDBOX_EXECUTION_FAILED';
    failureCode = code;
    // 不复制可能包含代理凭证的上游异常字符串。
    process.stderr.write(`[LimeA sandbox] ${JSON.stringify(diagnostic)}\n`);
  } finally {
    if (proxyStarted) {
      try {
        await SandboxManager.reset();
      } catch (cleanupError) {
        cleanupDiagnostic = mxcFailure(cleanupError, 'cleanup');
        clean = false;
      }
    }
    if (finished)
      await save({
        phase: 'finished',
        verified: clean,
        exitCode: finished.exitCode,
        reason: failureCode ?? (finished.timedOut ? 'timeout' : ''),
        ...(diagnostic ? { diagnostic } : {}),
        ...(cleanupDiagnostic ? { cleanupDiagnostic } : {}),
      });
    else
      await save({
        phase: 'failed',
        code: failureCode ?? 'SANDBOX_EXECUTION_FAILED',
        // 未取得句柄只证明启动结果不明，不把“已调用接口”写成“已启动”。
        ...(processHandle ? { started: true } : attempted ? {} : { started: false }),
        verified: !attempted && clean,
        ...(diagnostic ? { diagnostic } : {}),
        ...(cleanupDiagnostic ? { cleanupDiagnostic } : {}),
      });
    await writeQueue;
    processHandle?.dispose();
    controls.close();
    process.stdin.destroy();
    await unlink(planPath).catch(() => {});
  }
}
void main().catch(() => {
  process.stderr.write('[LimeA sandbox] HOST_FAILED\n');
  process.exitCode = 125;
});
