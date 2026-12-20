import { performCommandUserAction } from '../../../application/commands/command-user-action.ts';
import { createWorkspacePaths } from '../../../../out/execution/infrastructure/filesystem/workspace-paths.js';
import { DEFAULT_SUBAGENT_SETTINGS } from '../../../../out/execution/shared/contracts/subagents.js';
import {
  assertFileRewindAllowed,
  assertWorkspaceWriteAllowed,
  coordinateCommands,
} from '../../../../out/execution/application/commands/command-coordination.js';
import { FileReadError } from '../../../../out/execution/harness/ports/file-reader.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, mkdir, rm, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { tracingChannel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createRunController } from '../../../../out/execution/harness/index.js';
import { createCommandTools } from '../../../../out/execution/harness/tools/builtin/commands.js';
import { createCommandService } from '../../../../out/execution/application/commands/command-service.js';
import { createToolPermissions } from '../../../../out/execution/application/conversations/tool-permissions.js';
import { createCommandLogs } from '../../../../out/execution/infrastructure/commands/logs.js';
import { createShellCatalog } from '../../../../out/execution/infrastructure/commands/shells.js';
import {
  createCommandProcessDriver,
  commandEnvironment,
} from '../../../../out/execution/infrastructure/commands/process-driver.js';
import {
  probeWindowsProcess,
  type WindowsProcessState,
} from '../../../../out/execution/infrastructure/commands/windows-process-probe.js';
import {
  windowsJobScript,
  WINDOWS_JOB_SOURCE,
} from '../../../../out/execution/infrastructure/commands/windows-job.js';
import {
  shellInputSchema,
  jobInputSchema,
  COMMAND_LOG_MAX_BYTES,
  COMMAND_MODEL_MAX_BYTES,
} from '../../../../out/execution/shared/contracts/commands.js';
import { openDatabase } from '../../../../out/storage/infrastructure/database/open-database.js';
import { createChatService } from '../../../../out/execution/application/conversations/chat-service.js';
import { emptyModelResponse } from '../../../../out/execution/shared/contracts/model-attempts.js';
import { EnvironmentFrame } from '../../../../out/execution/infrastructure/commands/environment-frame.js';
import { readMxcReceipt } from '../../../../out/execution/infrastructure/commands/mxc-process.js';
import { startMxcProcess } from '../../../../out/execution/infrastructure/commands/mxc-process.js';
import { restrictedShellReason } from '../../../../out/execution/infrastructure/commands/shell-support.js';
import { mxcFailure } from '../../../../out/execution/infrastructure/commands/mxc-failure.js';
import { CommandError } from '../../../../out/execution/shared/contracts/commands.js';
import { MXC_VERSION } from '../../../../out/execution/shared/sandbox/mxc-version.js';
import type {
  CommandProcess,
  CommandProcessDriver,
} from '../../../../out/execution/application/ports/command-process.js';
import type { CommandService } from '../../../../out/execution/application/commands/command-service.js';
import type { ShellCatalog } from '../../../../out/execution/infrastructure/commands/shells.js';
import type {
  CommandRecord,
  CommandResult,
  CommandScope,
  ShellSnapshot,
} from '../../../../out/execution/shared/contracts/commands.js';
import type { ConversationStore } from '../../../../out/execution/application/ports/conversation-store.js';
import type { PermissionMode } from '../../../../out/execution/shared/contracts/workspaces.js';
import type { RunController, RunEvent } from '../../../../out/execution/harness/index.js';
import type { ModelMessage } from 'ai';

// authorize 的运行与执行意图桩只携带授权判定所需字段；类型上对齐端口参数。
type AuthorizeRun = Parameters<ReturnType<typeof createToolPermissions>['authorize']>[0];
type AuthorizeExecution = Parameters<ReturnType<typeof createToolPermissions>['authorize']>[1];

const snapshot: ShellSnapshot = {
  id: 'test-shell',
  dialect: 'pwsh',
  name: 'Test PowerShell',
  version: '7',
  platform: process.platform,
  file: process.execPath,
  args: [],
};

test(
  '系统 PATH 下探测商店版 PowerShell 7，同方言调用仍保持原安装快照',
  { skip: process.platform !== 'win32', timeout: 45000 },
  async (context) => {
    const exec = promisify(execFile);
    const { stdout } = await exec(
      join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); @{ path=([Environment]::GetEnvironmentVariable('Path','Machine')+';'+[Environment]::GetEnvironmentVariable('Path','User')); packages=@(Get-AppxPackage -Name Microsoft.PowerShell | ForEach-Object { Join-Path $_.InstallLocation 'pwsh.exe' }) } | ConvertTo-Json -Compress`,
      ],
      { windowsHide: true, timeout: 10000 },
    );
    const environment = JSON.parse(stdout);
    if (!environment.packages.length) {
      context.skip('本机未安装商店版 PowerShell；此项不计作商店安装探测通过');
      return;
    }
    // 独立子进程只使用系统和用户 PATH，防止开发工具自带的 PowerShell 掩盖漏探测。
    const result = await exec(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
         import { realpath } from 'node:fs/promises';
         import { createShellCatalog } from './out/execution/infrastructure/commands/shells.js';
         const catalog = createShellCatalog({ getCommandPreference: async () => 'auto' });
         const settings = await catalog.settings();
         const packages = await Promise.all(JSON.parse(process.env.LIMEA_TEST_STORE_SHELLS).map(path => realpath(path)));
         const store = settings.installations.find(item => packages.some(path => path.toLowerCase() === item.file.toLowerCase()));
         assert.ok(store, '商店安装必须进入解释器目录');
         assert.ok(Number.parseInt(store.version, 10) >= 7);
         const compatible = settings.installations.some(item => item.dialect === 'pwsh' && !item.reason);
         if (compatible) {
           const restricted = await catalog.forMode('auto');
           assert.ok(Number.parseInt(restricted.version, 10) >= 7);
           assert.ok(!/\\\\WindowsApps\\\\/i.test(restricted.file));
         } else await assert.rejects(catalog.forMode('auto'), {code:'SHELL_UNAVAILABLE'});
         const { available, reason, ...snapshot } = store;
         assert.deepEqual(await catalog.resolve('pwsh', snapshot), snapshot);
         assert.deepEqual(await catalog.resolve(undefined, snapshot), snapshot);
         await assert.rejects(catalog.resolve('bash', snapshot), { code: 'SHELL_SELECTION_MISMATCH' });
         console.log(JSON.stringify({ file: store.file, version: store.version }));`,
      ],
      {
        env: {
          ...process.env,
          PATH: environment.path,
          LIMEA_TEST_STORE_SHELLS: JSON.stringify(environment.packages),
        },
        windowsHide: true,
        timeout: 30000,
      },
    );
    assert.ok(Number.parseInt(JSON.parse(result.stdout).version, 10) >= 7);
  },
);

test('已落库的 0008 命令迁移保留原始摘要，结构变化另加版本', async () => {
  // 摘要取自用户已执行的首版账本；不能跟随迁移源文件一起改写。
  const published = 'be85895aa34c31cfdf7719f20d3114ab52f6ff88ef392cd979f218595e20e6aa';
  const resources = resolve('src/infrastructure/database/migrations');
  const sql = (await readFile(join(resources, '0008_command_tools.sql'), 'utf8')).replace(
    /\r\n/g,
    '\n',
  );
  const manifest: { id: string; sha256: string }[] = JSON.parse(
    await readFile(join(resources, 'manifest.json'), 'utf8'),
  );
  assert.equal(createHash('sha256').update(sql).digest('hex'), published);
  assert.equal(manifest.find((entry) => entry.id === '0008_command_tools')!.sha256, published);
});

test('MXC 结构化诊断保留原生失败事实，异常正文与代理凭证不进入回执', () => {
  const secret = 'must-never-be-persisted';
  const error = Object.assign(
    new Error(
      `proxy=http://srt:${secret}@127.0.0.1:9000 CreateProcessW(PROC_THREAD_ATTRIBUTE_SECURITY_ENVIRONMENT) failed: WIN32_ERROR(5)`,
    ),
    {
      name: 'MxcError',
      code: 'backend_error',
      details: { ffiStatus: 12, password: secret },
    },
  );
  const fact = mxcFailure(error, 'spawn');
  assert.deepEqual(fact, {
    stage: 'spawn',
    category: 'backend_error',
    operation: 'CreateProcessW',
    nativeCode: '5',
    ffiStatus: 12,
  });
  assert.ok(!JSON.stringify(fact).includes(secret));
  const structured = mxcFailure(
    Object.assign(error, {
      operation: 'IsoSessionOps.RunProcessWithOptionsAsync',
      nativeCode: '0x80070005',
    }),
    'spawn',
  );
  assert.equal(structured.operation, 'IsoSessionOps.RunProcessWithOptionsAsync');
  assert.equal(structured.nativeCode, '0x80070005');
  const malformed = mxcFailure(
    Object.assign(new Error(secret), {
      code: 'http://srt:' + secret,
      operation: 'http://srt:' + secret,
      nativeCode: secret,
    }),
    'cleanup',
  );
  assert.deepEqual(malformed, { stage: 'cleanup', category: 'SANDBOX_EXECUTION_FAILED' });
  assert.deepEqual(
    mxcFailure(
      Object.assign(new Error(secret), {
        code: 'EACCES',
        syscall: 'listen',
        address: '127.0.0.1',
        port: 60080,
        path: secret,
      }),
      'proxy',
    ),
    { stage: 'proxy', category: 'EACCES', operation: 'listen' },
  );
  assert.deepEqual(
    mxcFailure(Object.assign(new Error(secret), { code: 'EACCES', syscall: secret }), 'proxy'),
    { stage: 'proxy', category: 'EACCES' },
  );
});

test('商店版受限解释器在执行意图前拒绝，完全访问仍可明确选用', () =>
  fixture(async ({ start, driver, store }) => {
    const storeShell = {
      ...snapshot,
      platform: 'win32',
      version: '7.6.6',
      file: 'C:\\Program Files\\WindowsApps\\Microsoft.PowerShell_7.6.6.0_x64__test\\pwsh.exe',
    };
    assert.match(restrictedShellReason(storeShell)!, /商店版.*MSI/);
    const portableShell = { ...storeShell, file: 'D:\\tools\\PowerShell-7.7.0-win-x64\\pwsh.exe' };
    assert.equal(restrictedShellReason(portableShell), null);
    assert.match(restrictedShellReason(storeShell)!, /商店版.*MSI.*zip/);
    driver.availability = (mode, shell) =>
      mode !== 'full' && shell ? restrictedShellReason(shell) : null;
    const rejected = await start({ command: 'python --version' }, 'auto', storeShell);
    await rejected.done;
    assert.equal((await rejected.tool()).errorCode, 'SANDBOX_SHELL_UNSUPPORTED');
    assert.equal(await rejected.record(), undefined);
    assert.equal((await store.listCommands({ active: true })).length, 0);
  }));

test('未核实启动的遗留执行只在系统重启后恢复占用，结果保持未知且不重放', () =>
  fixture(async ({ start, driver, directory, commands, store, db }) => {
    const originalStart = driver.start;
    driver.describe = () => ({
      policyVersion: `mxc:${MXC_VERSION.commit}:v1`,
      environment: {
        path: null,
        account: 'mxc-base-container:current-user',
        profile: 'enabled',
        profileObserved: 'unknown',
      },
    });
    driver.start = async () => {
      throw new CommandError('SPAWN_UNCONFIRMED');
    };
    const failed = await start({ command: 'old command' }, 'auto');
    await failed.done;
    const record = await failed.record();
    const control = join(directory, 'control');
    const receipt = {
      executionId: record.executionId,
      logVersion: record.logVersion,
      phase: 'failed',
      started: true,
      verified: false,
      pid: 0,
      startedAt: record.startedAt,
      code: 'SANDBOX_EXECUTION_FAILED',
    };
    await writeFile(join(control, record.executionId + '.json'), JSON.stringify(receipt));
    let bootedAt = record.startedAt - 1000;
    const native = createCommandProcessDriver({
      controlDirectory: control,
      readBootTime: async () => bootedAt,
    });
    driver.reconcile = native.reconcile;
    assert.equal(
      await native.reconcile(record),
      null,
      '同一次系统启动中的应用重启不能当成清理证明',
    );
    const busy = await start({ command: 'retry' }, 'auto');
    await busy.done;
    assert.equal((await busy.tool()).errorCode, 'EXECUTOR_BUSY');
    assert.match((await busy.tool()).errorMessage!, /执行记录编号不能作为 job_id/);
    assert.ok(!(await busy.tool()).errorMessage!.includes(record.executionId));
    db.store.createSession({ sessionId: 'other', title: '另一个会话' });
    const other = await start({ command: 'other retry' }, 'auto', snapshot, 'other');
    await other.done;
    assert.match((await other.tool()).errorMessage!, /其他会话/);
    assert.ok(!(await other.tool()).errorMessage!.includes(record.executionId));
    bootedAt = Date.now() + 60_000;
    assert.equal(await native.reconcile(record), null, '未来的系统时间不是有效证据');
    await delay(10);
    bootedAt = record.finishedAt! + 1;
    await commands.list('session');
    const recovered = await failed.record();
    assert.equal(recovered.status, 'failed');
    assert.equal(recovered.cleanupState, 'verified');
    assert.equal(recovered.exitCode, null);
    assert.equal(recovered.recovery!.executionResult, 'unknown');
    assert.equal(recovered.recovery!.bootedAt, bootedAt);
    assert.equal((await store.listCommands({ active: true })).length, 0);
    assert.equal((await failed.tool()).errorCode, 'SPAWN_UNCONFIRMED');
    driver.start = originalStart;
  }));

test('受限启动错误经父进程传递安全诊断，未取得句柄时保持未知', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-mxc-start-failure-'));
  try {
    const host = join(directory, 'fake-host.mjs');
    const executions = ['before', 'unknown'];
    const ordinaryScripts = executions.map((id) => join(directory, id + '.ps1'));
    const sandboxPlans: string[] = [];
    const ordinaryLaunches: string[] = [];
    const starts = tracingChannel('child_process.spawn').start;
    const observe = (message: unknown) => {
      const { process: child } = message as { process: ChildProcess };
      const [, entry, plan] = child.spawnargs;
      if (child.spawnfile === process.execPath && entry === host && plan) sandboxPlans.push(plan);
      // 完全访问驱动用 -File 启动本次执行的脚本。和宿主启动分开核对，避免漏掉回退。
      const script = child.spawnargs.find((arg) => ordinaryScripts.includes(arg));
      if (script) ordinaryLaunches.push(script);
    };
    starts.subscribe(observe);
    t.after(() => {
      starts.unsubscribe(observe);
    });
    await writeFile(
      host,
      `import{readFile,writeFile}from'node:fs/promises';import{join,dirname}from'node:path';const p=JSON.parse(await readFile(process.argv[2],'utf8'));await writeFile(join(dirname(process.argv[2]),p.executionId+'.json'),JSON.stringify({executionId:p.executionId,logVersion:p.logVersion,phase:'failed',pid:0,startedAt:1,verified:p.command==='before',...(p.command==='before'?{started:false}:{}),code:'SANDBOX_EXECUTION_FAILED',diagnostic:{stage:'spawn',category:'backend_error',operation:'CreateProcessW',nativeCode:'5'}}));`,
    );
    for (const command of executions) {
      // startMxcProcess 只消费标识、shell 与时间窗口；类型上补齐 CommandRecord 契约形态。
      const record = {
        executionId: command,
        logVersion: 'v',
        command,
        cwd: directory,
        shell: snapshot,
        permissionMode: command === 'before' ? 'request' : 'auto',
        pid: null,
        startedAt: Date.now(),
        deadlineAt: Date.now() + 10000,
      } as unknown as CommandRecord;
      const scope = {
        workspaceRoot: directory,
        signal: new AbortController().signal,
      } as CommandScope;
      const mxc = { hostPath: host, resources: directory, srtHelper: 'unused' };
      const start =
        process.platform === 'win32' && process.arch === 'x64'
          ? createCommandProcessDriver({ controlDirectory: directory, mxc }).start(record, scope)
          : startMxcProcess(record, scope, {
              ...mxc,
              controlDirectory: directory,
              environment: commandEnvironment(),
            });
      await assert.rejects(start, (error: NodeJS.ErrnoException) => {
        assert.equal(
          error.code,
          command === 'before' ? 'SANDBOX_EXECUTION_FAILED' : 'SPAWN_UNCONFIRMED',
        );
        assert.match(error.message, /CreateProcessW，系统错误 5/);
        return true;
      });
    }
    assert.deepEqual(
      sandboxPlans,
      executions.map((id) => join(directory, id + '.plan.json')),
    );
    assert.deepEqual(ordinaryLaunches, []);
  } finally {
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-mxc-start-failure-')));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('首版 0008 升级到追加版本时保留审批、工具及历史账本', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-command-0008-upgrade-'));
  const databasePath = join(directory, 'old.sqlite');
  const resources = resolve('src/infrastructure/database/migrations');
  let database;
  try {
    const oldResources = join(directory, 'migrations');
    await mkdir(oldResources);
    const fullManifest: { id: string; file: string; sha256: string }[] = JSON.parse(
      await readFile(join(resources, 'manifest.json'), 'utf8'),
    );
    const latest = fullManifest.at(-1)!.id;
    const manifest = fullManifest.filter((entry) => entry.id <= '0008_command_tools');
    for (const entry of manifest)
      await cp(join(resources, entry.file), join(oldResources, entry.file));
    await writeFile(join(oldResources, 'manifest.json'), JSON.stringify(manifest));
    database = await openDatabase({ databasePath, migrationsDirectory: oldResources });
    database.close();
    database = null;
    const old = new DatabaseSync(databasePath);
    try {
      old.exec(`
        PRAGMA foreign_keys=ON;
        BEGIN;
        INSERT INTO sessions(session_id,title,created_at,updated_at) VALUES('legacy','旧会话',1,2);
        INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at)
          VALUES('run','legacy','key','user','output','completed',1,2);
        INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,content,created_at,updated_at)
          VALUES('user','legacy','run',1,'user','complete','原始输入',1,1),('output','legacy','run',2,'assistant','complete','原始回复',1,2);
        INSERT INTO model_steps VALUES('step','run',0,'complete',1,2);
        INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,error_code,created_at,started_at,finished_at)
          VALUES('tool','run','step','call','output','part',0,'shell','failed','{"command":"old command"}','OLD_FAILURE',1,1,2);
        INSERT INTO tool_approvals VALUES('approval-directory','tool','outside','directory','{"command":"old command"}','approved',0,1,2);
        COMMIT;
      `);
    } finally {
      old.close();
    }
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    database.close();
    database = null;
    const upgraded = new DatabaseSync(databasePath);
    try {
      const ledger = upgraded
        .prepare('SELECT id,checksum FROM _limea_migrations ORDER BY id')
        .all();
      assert.equal(
        ledger.find((entry) => entry.id === '0008_command_tools').checksum,
        manifest.at(-1)!.sha256,
      );
      assert.equal(ledger.at(-1).id, latest);
      assert.deepEqual(
        {
          ...upgraded.prepare('SELECT kind,access_mode,status,automatic FROM tool_approvals').get(),
        },
        { kind: 'directory', access_mode: 'read', status: 'approved', automatic: 0 },
      );
      assert.deepEqual(
        { ...upgraded.prepare('SELECT error_code,error_message FROM tool_executions').get() },
        { error_code: 'OLD_FAILURE', error_message: null },
      );
      assert.equal(
        upgraded.prepare("SELECT content FROM messages WHERE message_id='output'").get().content,
        '原始回复',
      );
      upgraded.exec(
        `INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at,decided_at) VALUES('approval-domain','tool','example.test','domain','read','{"command":"old command"}','denied',0,3,4)`,
      );
      assert.equal(upgraded.prepare('SELECT count(*) AS n FROM tool_approvals').get().n, 2);
      assert.deepEqual(upgraded.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(upgraded.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      upgraded.close();
    }
    const backups = await import('node:fs/promises').then((fs) =>
      fs.readdir(join(directory, 'backups')),
    );
    assert.ok(backups.some((file) => file.startsWith(`before-0008_command_tools-to-${latest}-`)));
  } finally {
    database?.close();
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-command-0008-upgrade-')));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('环境帧跨字节切分只移除首次启动信息，后续原始输出保持不变', async () => {
  const nonce = 'test-marker';
  const value = { path: 'C:/命令工具;E:/bin', account: 'test-user' };
  const frame = Buffer.from(
    '\x1eLIMEA_' + nonce + ':' + Buffer.from(JSON.stringify(value)).toString('base64') + '\x1f',
  );
  const bytes = Buffer.concat([
    Buffer.from('配置输出😀\n'),
    frame,
    Buffer.from('命令输出😀\n'),
    frame,
  ]);
  let observed;
  const filter = new EnvironmentFrame(nonce, (event) => {
    observed = event;
  });
  const collected: Buffer[] = [];
  filter.on('data', (chunk) => collected.push(chunk));
  const ended = new Promise((accept, reject) => {
    filter.on('end', accept);
    filter.on('error', reject);
  });
  for (let i = 0; i < bytes.length; i++) filter.write(bytes.subarray(i, i + 1));
  filter.end();
  await ended;
  assert.deepEqual(observed, value);
  assert.deepEqual(
    Buffer.concat(collected),
    Buffer.concat([Buffer.from('配置输出😀\n命令输出😀\n'), frame]),
  );
});

test('损坏、错误归属和不匹配进程身份的沙箱回执不能作为清理证据', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-receipt-'));
  const record = {
    executionId: 'execution',
    logVersion: 'version',
    pid: 123,
    startedAt: 456,
  } as unknown as CommandRecord;
  const file = join(directory, 'execution.json');
  const valid = { ...record, phase: 'finished', verified: true, exitCode: 0 };
  try {
    for (const value of [
      { ...valid, pid: null },
      { ...valid, logVersion: 'other' },
      { ...valid, pid: 124 },
      { ...valid, startedAt: 455 },
      { ...valid, verified: 'true' },
    ]) {
      await writeFile(file, JSON.stringify(value));
      assert.equal(await readMxcReceipt(directory, record), null);
    }
    await writeFile(file, JSON.stringify(valid));
    assert.equal((await readMxcReceipt(directory, record)).verified, true);
  } finally {
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-receipt-')));
    await rm(directory, { recursive: true, force: true });
  }
});

test('完全访问只有已核实清理的未启动失败回执能解除重启后的未知状态', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-full-receipt-'));
  const record = {
    executionId: 'execution',
    permissionMode: 'full',
    startedAt: 123,
  } as unknown as CommandRecord;
  const driver = createCommandProcessDriver({ controlDirectory: directory });
  const file = join(directory, 'execution.json');
  try {
    for (const receipt of [
      { phase: 'created', started: false, pid: 456, startedAt: 123 },
      { phase: 'failed', started: false },
      { phase: 'failed', started: false, verified: false },
      { phase: 'failed', started: false, verified: 'true' },
    ]) {
      await writeFile(file, JSON.stringify(receipt));
      assert.equal(await driver.reconcile(record), null);
    }
    await writeFile(file, JSON.stringify({ phase: 'failed', started: false, verified: true }));
    assert.deepEqual(await driver.reconcile(record), {
      exitCode: null,
      treeExited: true,
      cleanupVerified: true,
      reason: 'SPAWN_FAILED',
    });
  } finally {
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-full-receipt-')));
    await rm(directory, { recursive: true, force: true });
  }
});

test('完全访问迟到已核实回执与整机重启恢复：严格校验身份、拒绝错配并清理残留脚本', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-full-reconcile-'));
  const baseTime = Date.now() - 60_000;
  let bootedAt: number | null = baseTime - 5_000;
  const driver = createCommandProcessDriver({
    controlDirectory: directory,
    readBootTime: async () => bootedAt,
  });
  const baseRecord = {
    executionId: 'exec-full',
    logVersion: 'log-v1',
    permissionMode: 'full',
    status: 'unknown',
    pid: null,
    startedAt: baseTime,
    finishedAt: baseTime + 22_000,
  } as unknown as CommandRecord;
  const receiptFile = join(directory, 'exec-full.json');
  const scriptFile = join(directory, 'exec-full.ps1');
  try {
    // 1. pid === null（SPAWN_UNCONFIRMED）收到迟到的存量格式 finished + verified 回执（startedAt 晚于准备时间）
    await writeFile(scriptFile, 'Write-Output "leftover"');
    await writeFile(
      receiptFile,
      JSON.stringify({
        phase: 'finished',
        reason: '',
        verified: true,
        startedAt: baseTime + 30_000,
        pid: 68384,
        exitCode: 137,
      }),
    );
    assert.deepEqual(await driver.reconcile!(baseRecord), {
      exitCode: 137,
      treeExited: true,
      cleanupVerified: true,
      pid: 68384,
      startedAt: baseTime + 30_000,
    });
    assert.equal(existsSync(scriptFile), false, '核实完成后应清理残留 .ps1 脚本');

    // 2. record.pid !== null 时必须精确匹配 pid 与 startedAt；错配时即使整机重启也不得误放行
    bootedAt = baseTime + 40_000;
    const runningRecord = {
      ...baseRecord,
      pid: 68384,
      startedAt: baseTime + 30_000,
    } as unknown as CommandRecord;
    await writeFile(
      receiptFile,
      JSON.stringify({
        phase: 'finished',
        reason: '',
        verified: true,
        startedAt: baseTime + 30_000,
        pid: 99999,
        exitCode: 0,
      }),
    );
    assert.equal(await driver.reconcile!(runningRecord), null);
    await writeFile(
      receiptFile,
      JSON.stringify({
        phase: 'finished',
        reason: 'timeout',
        verified: true,
        startedAt: baseTime + 30_000,
        pid: 68384,
        exitCode: 137,
      }),
    );
    assert.deepEqual(await driver.reconcile!(runningRecord), {
      exitCode: 137,
      treeExited: true,
      cleanupVerified: true,
      reason: 'timeout',
      pid: 68384,
      startedAt: baseTime + 30_000,
    });

    // 3. 非法类型字段或 executionId/logVersion 错配均 fail-closed，不落入整机重启恢复
    for (const invalid of [
      {
        executionId: 'other-exec',
        phase: 'finished',
        verified: true,
        pid: 68384,
        startedAt: baseTime + 30_000,
      },
      {
        logVersion: 'wrong-log',
        phase: 'failed',
        started: false,
        verified: false,
      },
      { phase: 'finished', verified: true, pid: '68384', startedAt: baseTime + 30_000 },
      { phase: 'finished', verified: true, pid: 68384, startedAt: '12345' },
      {
        phase: 'finished',
        verified: true,
        pid: 68384,
        startedAt: baseTime + 30_000,
        exitCode: '0',
      },
      {
        phase: 'finished',
        verified: true,
        pid: 68384,
        startedAt: baseTime + 30_000,
        reason: 'r'.repeat(129),
      },
    ]) {
      await writeFile(receiptFile, JSON.stringify(invalid));
      assert.equal(await driver.reconcile!(baseRecord), null);
    }

    // 4. 无已核实回执时：同次开机与未来启动时间拒绝，整机重启后恢复并清理 .ps1
    await rm(receiptFile, { force: true });
    await writeFile(scriptFile, 'Write-Output "reboot-leftover"');
    bootedAt = baseTime - 1_000;
    assert.equal(await driver.reconcile!(baseRecord), null);
    bootedAt = Date.now() + 60_000;
    assert.equal(await driver.reconcile!(baseRecord), null);
    bootedAt = baseTime + 40_000;
    const rebooted = await driver.reconcile!(baseRecord);
    assert.equal(rebooted?.treeExited, true);
    assert.equal(rebooted?.cleanupVerified, true);
    assert.equal(rebooted?.reason, 'EXECUTION_UNKNOWN_AFTER_SYSTEM_RESTART');
    assert.equal(rebooted?.recovery?.kind, 'system-restart');
    assert.equal(rebooted?.recovery?.bootedAt, bootedAt);
    assert.equal(existsSync(scriptFile), false, '整机重启恢复后应清理残留 .ps1 脚本');
  } finally {
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-full-reconcile-')));
    await rm(directory, { recursive: true, force: true });
  }
});

test('Read 复用同一运行的目录审批，下一运行不继承授权', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-shared-scope-'));
  const workspace = join(directory, 'workspace'),
    outside = join(directory, 'outside');
  await mkdir(workspace);
  await mkdir(outside);
  const file = join(outside, 'read.txt');
  await writeFile(file, 'read');
  const approvals = new Map();
  const permissions = createToolPermissions(
    {
      async getSession() {
        return null;
      },
      async captureToolPolicy(policy) {
        return policy;
      },
      async listRunScopes(runId) {
        return runId === 'current'
          ? [{ kind: 'directory', path: outside, accessMode: 'read' }]
          : [];
      },
      async createApproval(input) {
        const value = {
          ...input,
          status: input.automatic ? 'approved' : 'denied',
          request: { approvalId: input.approvalId },
        };
        approvals.set(input.approvalId, value);
        return value;
      },
      async getApproval(id) {
        return approvals.get(id);
      },
      // 审批桩只实现授权判定读取的方法；类型上对齐 ConversationStore 全量契约。
    } as unknown as ConversationStore,
    createWorkspacePaths(),
  );
  try {
    const execution = {
      executionId: 'read',
      name: 'Read',
      input: { file_path: file },
    } as unknown as AuthorizeExecution;
    const signal = new AbortController().signal;
    const scope = await permissions.authorize(
      {
        runId: 'current',
        sessionId: 'session',
        workspaceRoot: workspace,
        permissionMode: 'auto',
      } as unknown as AuthorizeRun,
      execution,
      signal,
      async () => {},
    );
    assert.equal(scope.approvedFile, file);
    assert.equal(scope.fullAccess, undefined);
    assert.deepEqual(scope.allowedFiles, [file]);
    await assert.rejects(
      permissions.authorize(
        {
          runId: 'next',
          sessionId: 'session',
          workspaceRoot: workspace,
          permissionMode: 'auto',
        } as unknown as AuthorizeRun,
        execution,
        signal,
        async () => {},
      ),
      { code: 'read-approval-denied' },
    );
  } finally {
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-shared-scope-')));
    await rm(directory, { recursive: true, force: true });
  }
});

test('追加迁移保留旧 Read、审批、模型尝试与消息关联', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-command-upgrade-'));
  const databasePath = join(directory, 'legacy.sqlite');
  let database;
  try {
    const resources = resolve('src/infrastructure/database/migrations');
    const oldResources = join(directory, 'old-migrations');
    await mkdir(oldResources);
    const manifest: { id: string; file: string }[] = JSON.parse(
      await readFile(join(resources, 'manifest.json'), 'utf8'),
    );
    const oldManifest = manifest.filter((row) => row.id < '0008');
    for (const item of oldManifest)
      await cp(join(resources, item.file), join(oldResources, item.file));
    await writeFile(join(oldResources, 'manifest.json'), JSON.stringify(oldManifest));
    database = await openDatabase({ databasePath, migrationsDirectory: oldResources });
    database.close();
    database = null;
    const legacy = new DatabaseSync(databasePath);
    try {
      legacy.exec(`
        PRAGMA foreign_keys=ON;
        BEGIN;
        INSERT INTO sessions(session_id,title,created_at,updated_at) VALUES('legacy','旧会话',1,2);
        INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at)
          VALUES('legacy-run','legacy','key','legacy-user','legacy-output','completed',1,2);
        INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,content,created_at,updated_at)
          VALUES('legacy-user','legacy','legacy-run',1,'user','complete','读取',1,1),
                ('legacy-output','legacy','legacy-run',2,'assistant','complete','',1,2);
        INSERT INTO model_steps VALUES('legacy-step','legacy-run',0,'complete',1,2);
        INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,error_code,created_at,started_at,finished_at)
          VALUES('legacy-tool','legacy-run','legacy-step','call','legacy-output','part',0,'Read','failed','{"file_path":"old.txt"}','read-denied',1,1,2);
        INSERT INTO message_parts VALUES('legacy-output','part',0,'tool','','complete',1,2,'legacy-tool');
        INSERT INTO tool_approvals VALUES('legacy-approval','legacy-tool','old.txt','{"file_path":"old.txt"}','denied',0,1,2);
        INSERT INTO model_attempts VALUES('legacy-attempt','legacy-run','legacy-step',0,1,'failed',2,'{}','old-response',NULL);
        INSERT INTO model_retry_states VALUES('legacy-run','legacy-step','legacy-attempt',1,'{}');
        COMMIT;
      `);
      legacy.prepare('UPDATE model_attempts SET payload=?').run(
        JSON.stringify({
          attemptId: 'legacy-attempt',
          runId: 'legacy-run',
          sessionId: 'legacy',
          stepId: 'legacy-step',
          stepOrdinal: 0,
          attempt: 1,
          providerId: 'test',
          providerName: 'Test',
          modelId: 'test',
          modelName: 'Test',
          protocol: 'test',
          status: 'failed',
          startedAt: 1,
          finishedAt: 2,
          outputCommitted: false,
          failure: null,
          response: emptyModelResponse(),
        }),
      );
      legacy.prepare('UPDATE model_retry_states SET payload=?').run(
        JSON.stringify({
          runId: 'legacy-run',
          stepId: 'legacy-step',
          attemptId: 'legacy-attempt',
          attempt: 1,
          maxAttempts: 3,
          state: 'failed',
          category: null,
          statusCode: null,
          stopReason: 'not-retryable',
          nextAttemptAt: null,
          revision: 1,
        }),
      );
    } finally {
      legacy.close();
    }
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    const message = database.store.getMessage('legacy-output');
    assert.equal(message.parts[0].tool.name, 'Read');
    assert.equal(message.parts[0].tool.errorCode, 'read-denied');
    const inspect = new DatabaseSync(databasePath);
    try {
      assert.deepEqual(inspect.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(
        inspect.prepare('SELECT response_body FROM model_attempts').get().response_body,
        'old-response',
      );
      assert.equal(
        inspect.prepare('SELECT attempt_id FROM model_retry_states').get().attempt_id,
        'legacy-attempt',
      );
      const approval = inspect.prepare('SELECT kind,access_mode,status FROM tool_approvals').get();
      assert.deepEqual({ ...approval }, { kind: 'file', access_mode: 'read', status: 'denied' });
      assert.equal(database.store.getCommandPreference(), 'auto');
    } finally {
      inspect.close();
    }
  } finally {
    database?.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-command-upgrade-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
type OpenedDatabase = Awaited<ReturnType<typeof openDatabase>>;
// fixture 仓储把同步方法包成异步转发，键与签名同 ConversationStore 一一对应。
type AsyncStore = {
  [K in keyof ConversationStore]: (
    ...args: Parameters<ConversationStore[K]>
  ) => Promise<Awaited<ReturnType<ConversationStore[K]>>>;
};
// fake 驱动派生的进程句柄；process 在 start 之后才挂上。
type FakeHandle = {
  record: CommandRecord;
  scope: CommandScope;
  stdout: PassThrough;
  stderr: PassThrough;
  stopCalls: number;
  finish(code?: number | null, treeExited?: boolean): void;
  process?: CommandProcess;
};
// 运行结束只关心两类终态事件的运行身份、状态与错误码。
type TerminalEvent = {
  type: 'run-finished' | 'run-unconfirmed';
  runId: string;
  status?: 'completed' | 'cancelled' | 'failed';
  errorCode?: string;
};
type FixtureContext = {
  directory: string;
  root: string;
  db: OpenedDatabase;
  store: AsyncStore;
  runs: RunController;
  commands: CommandService;
  logs: ReturnType<typeof createCommandLogs>;
  handles: FakeHandle[];
  start: (
    input: unknown,
    mode?: PermissionMode,
    shellSnapshot?: ShellSnapshot,
    sessionId?: string,
  ) => Promise<{
    run: Awaited<ReturnType<RunController['start']>>;
    done: Promise<TerminalEvent>;
    record(): Promise<CommandRecord>;
    tool(): Promise<NonNullable<Awaited<ReturnType<ConversationStore['getToolExecution']>>>>;
  }>;
  until: <T>(check: () => T | Promise<T>) => Promise<NonNullable<T>>;
  events: RunEvent[];
  realShells: ShellCatalog;
  driver: CommandProcessDriver;
  starts: number;
  permissions: ReturnType<typeof createToolPermissions>;
};

async function fixture(
  action: (context: FixtureContext) => Promise<void>,
  {
    native = false,
    coordinated = false,
    modelFailure = false,
    skillResources,
  }: {
    native?: boolean;
    coordinated?: boolean;
    modelFailure?: boolean;
    skillResources?: (
      directory: string,
    ) => Promise<NonNullable<Parameters<typeof createToolPermissions>[8]>>;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-command-test-'));
  let db: OpenedDatabase | undefined,
    commands: CommandService | undefined,
    runs: RunController | undefined;
  try {
    const root = join(directory, 'workspace');
    await mkdir(root);
    db = await openDatabase({
      databasePath: join(directory, 'test.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    db.store.createSession({ sessionId: 'session', title: '命令测试' });
    db.store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: root });
    // 同步仓储包一层异步转发，键与签名同 ConversationStore 一一对应。
    const entries = Object.entries(db.store) as unknown as [
      string,
      (...args: unknown[]) => unknown,
    ][];
    const store = Object.fromEntries(
      entries.map(([key, value]) => [key, async (...args: unknown[]) => value(...args)]),
    ) as unknown as AsyncStore;
    const handles: FakeHandle[] = [];
    let starts = 0;
    const fake: CommandProcessDriver = {
      async start(record, scope) {
        starts++;
        const stdout = new PassThrough(),
          stderr = new PassThrough(),
          done = Promise.withResolvers<{ exitCode: number | null; treeExited: boolean }>();
        const handle: FakeHandle = {
          record,
          scope,
          stdout,
          stderr,
          stopCalls: 0,
          finish(code = 0, treeExited = true) {
            stdout.end();
            stderr.end();
            done.resolve({ exitCode: code, treeExited });
          },
        };
        handles.push(handle);
        const processHandle: CommandProcess = {
          startedAt: Date.now(),
          pid: 1000 + starts,
          identity: 'fake-' + starts,
          stdout,
          stderr,
          ended: done.promise,
          async stop() {
            handle.stopCalls++;
            handle.finish(137);
          },
          async cleanup() {
            return true;
          },
        };
        handle.process = processHandle;
        return processHandle;
      },
    };
    const controlDirectory = join(directory, 'control'),
      logs = createCommandLogs(join(directory, 'logs'));
    const realShells = createShellCatalog(store);
    // 测试桩目录只覆盖命令服务初始化用到的方法；类型上对齐 ShellCatalog。
    const stubShells = {
      settings: async () => ({ selected: 'auto', installations: [], resolved: snapshot }),
      select: async () => {},
      resolve: async (_override: unknown, value?: ShellSnapshot) => value ?? snapshot,
    } as unknown as ShellCatalog;
    const shells = native ? realShells : stubShells;
    // ensureSandbox 供测试跳过真实沙箱准备，尚未列入驱动的选项类型，先落到无类型中间变量。
    const nativeDriverOptions = { controlDirectory, ensureSandbox: async () => {} };
    const driver: CommandProcessDriver = native
      ? createCommandProcessDriver(nativeDriverOptions)
      : fake;
    commands = createCommandService({ store, logs, shells, driver, controlDirectory });
    await commands.initialize();
    const permissions = createToolPermissions(
      store,
      createWorkspacePaths(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      await skillResources?.(directory),
    );
    const events: RunEvent[] = [];
    const completed = new Map<string, PromiseWithResolvers<TerminalEvent>>();
    let calls = 0;
    const fAgentStore = db.store;
    runs = createRunController({
      ...(coordinated
        ? {
            coordination: coordinateCommands(
              store as unknown as Parameters<typeof coordinateCommands>[0],
              commands,
              {
                started: async () => {},
                permits: () => true,
                beforeStep: async (run, stepId) => {
                  const events = fAgentStore
                    .pendingAgentEvents(run.sessionId)
                    .filter((e) => e.kind !== 'steer' || !e.taskId);
                  for (const event of events)
                    fAgentStore.stageAgentEvents({
                      runId: event.runId,
                      deliveryRunId: run.runId,
                      stepId,
                      eventIds: [event.eventId],
                    });
                  return events.map((e) => ({ role: 'user' as const, content: e.text }));
                },
                afterStep: async (_run, stepId) => {
                  fAgentStore.acknowledgeAgentEvents(stepId);
                },
                beforeComplete: async () => false,
                finishing: async () => {},
              },
            ),
          }
        : {}),
      store,
      tools: {
        definitions: createCommandTools(commands),
        store,
        authorize: permissions.authorize,
        release: permissions.release,
      },
      emit(event) {
        events.push(event);
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          completed.get(event.runId)?.resolve(event);
      },
    });
    async function start(
      input: unknown,
      mode: PermissionMode = 'full',
      shellSnapshot: ShellSnapshot = snapshot,
      sessionId = 'session',
    ) {
      let step = 0;
      const key = 'request-' + ++calls;
      const run = await runs!.start({
        sessionId,
        requestKey: key,
        content: '执行命令',
        modelRef: 'test',
        workspaceRoot: root,
        permissionMode: mode,
        shellSnapshot,
        loadHistory: async () => [],
        model: {
          toolsSupported: true,
          async *stream() {
            if (step++ === 0) {
              yield { type: 'tool-input-start', id: 'call', name: 'shell' };
              yield { type: 'tool-call', id: 'call', name: 'shell', input };
              yield { type: 'finish', toolCalls: true };
            } else {
              if (modelFailure) throw new Error('simulated model request failure');
              yield { type: 'text-start', id: 'answer' };
              yield { type: 'text-delta', id: 'answer', delta: '完成' };
              yield { type: 'text-end', id: 'answer' };
              yield { type: 'finish' };
            }
          },
        },
      });
      const terminal = Promise.withResolvers<TerminalEvent>();
      completed.set(run.runId, terminal);
      const prior = events.find(
        (e) => e.runId === run.runId && (e.type === 'run-finished' || e.type === 'run-unconfirmed'),
      );
      if (prior) terminal.resolve(prior as TerminalEvent);
      return {
        run,
        done: terminal.promise,
        // 断言助手按必存在返回；真缺失时由用例自身的断言暴露问题，类型上不留空档。
        async record() {
          const list = await store.listCommands({ sessionId });
          return list.find((r) => r.originRunId === run.runId)!;
        },
        async tool() {
          const msg = await store.getMessage(run.outputMessageId);
          const part = msg!.parts.find((p) => p.tool);
          return (part ? await store.getToolExecution(part.tool!.executionId) : null)!;
        },
      };
    }
    async function until<T>(check: () => T | Promise<T>): Promise<NonNullable<T>> {
      for (let i = 0; i < 500; i++) {
        const value = await check();
        if (value) return value;
        await delay(10);
      }
      throw new Error('timed out waiting for state');
    }
    await action({
      directory,
      root,
      db,
      store,
      runs,
      commands,
      logs,
      handles,
      start,
      until,
      events,
      realShells,
      driver,
      get starts() {
        return starts;
      },
      permissions,
    });
  } finally {
    await runs?.dispose();
    await commands?.dispose();
    db?.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-command-test-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test(
  '运行中切档只改变后续命令，同轮回退同步模型且拦截生成期间的旧方言命令',
  { skip: process.platform !== 'win32' },
  async () =>
    fixture(async ({ store, root, directory, logs, driver, handles, until }) => {
      const workspace = await store.registerWorkspace({
        workspaceId: 'dynamic-workspace',
        root,
        kind: 'project',
        selected: true,
      });
      const bash: ShellSnapshot = {
        ...snapshot,
        id: 'dynamic-bash',
        name: 'Git Bash',
        dialect: 'bash',
        file: process.execPath,
        version: '5.2',
        platform: 'win32',
      };
      const pwsh: ShellSnapshot = {
        ...snapshot,
        id: 'dynamic-pwsh',
        name: 'PowerShell 7',
        dialect: 'pwsh',
        file: process.execPath,
        version: '7.6',
        platform: 'win32',
      };
      const catalog = createShellCatalog(store, {
        discover: async () => ({
          version: 1,
          platform: 'win32',
          detectedAt: 1,
          entries: [bash, pwsh].map((shell) => ({ shell, size: 1, modifiedAt: 1 })),
        }),
        inspect: async () => true,
      });
      await catalog.select(bash.id);
      const service = createCommandService({
        store,
        driver,
        logs,
        shells: catalog,
        controlDirectory: join(directory, 'dynamic-control'),
      });
      await service.initialize();
      const permissions = createToolPermissions(store, createWorkspacePaths(), undefined, (mode) =>
        catalog.forMode(mode),
      );
      const controller = createRunController({
        store,
        emit() {},
        tools: {
          definitions: createCommandTools(service),
          store,
          authorize: permissions.authorize,
          modelContext: permissions.modelContext,
          release: permissions.release,
        },
      });
      const raceReady = Promise.withResolvers<void>(),
        resume = Promise.withResolvers<void>();
      const requests: (ModelMessage | undefined)[] = [];
      let step = 0;
      try {
        const run = await controller.start({
          sessionId: 'session',
          requestKey: 'dynamic',
          content: 'run',
          modelRef: 'fixture',
          workspaceRoot: root,
          workspaceId: workspace.workspaceId,
          permissionMode: 'full',
          shellSnapshot: bash,
          loadHistory: async () => [],
          model: {
            toolsSupported: true,
            async *stream(input) {
              const index = step++;
              requests.push(input.messages.at(-1));
              if (index === 3) {
                raceReady.resolve();
                await resume.promise;
              }
              if (index >= 5) {
                yield { type: 'text-start', id: 'answer' };
                yield { type: 'text-delta', id: 'answer', delta: 'done' };
                yield { type: 'text-end', id: 'answer' };
                yield { type: 'finish' };
                return;
              }
              const command = [
                'echo first',
                'Write-Output second',
                'echo third',
                'echo stale-bash',
                'Write-Output fourth',
              ][index];
              yield { type: 'tool-input-start', id: 'call-' + index, name: 'shell' };
              yield {
                type: 'tool-call',
                id: 'call-' + index,
                name: 'shell',
                input: { command, foreground_wait_ms: 0 },
              };
              yield { type: 'finish', toolCalls: true };
            },
          },
        });
        await until(() => handles.length === 1);
        await store.setPermission({ sessionId: 'session', mode: 'auto' });
        assert.equal(handles[0].record.permissionMode, 'full');
        assert.equal(handles[0].record.shell.dialect, 'bash');
        assert.equal(handles[0].stopCalls, 0);
        handles[0].finish();
        await until(() => handles.length === 2);
        assert.equal(handles[1].record.permissionMode, 'auto');
        assert.equal(handles[1].record.shell.dialect, 'pwsh');
        assert.match(requests[1]!.content as string, /pwsh.*permission mode: auto/);
        await store.setPermission({ sessionId: 'session', mode: 'full' });
        assert.equal(handles[1].record.permissionMode, 'auto');
        assert.equal(handles[1].stopCalls, 0);
        handles[1].finish();
        await until(() => handles.length === 3);
        assert.equal(handles[2].record.shell.dialect, 'bash');
        handles[2].finish();
        await raceReady.promise;
        await store.setPermission({ sessionId: 'session', mode: 'request' });
        resume.resolve();
        const approval = await until(async () =>
          (await store.listApprovals('session')).find(
            (item) => item.status === 'pending' && item.kind === 'command',
          ),
        );
        assert.equal(handles.length, 3, '生成中切档的旧 Bash 脚本未执行，新命令仍需请求审批');
        await permissions.decide({ approvalId: approval.request.approvalId, approved: true });
        await until(() => handles.length === 4);
        assert.equal(handles[3].record.permissionMode, 'request');
        assert.equal(handles[3].record.shell.dialect, 'pwsh');
        assert.equal(handles[3].record.command, 'Write-Output fourth');
        handles[3].finish();
        await until(async () => (await store.getRun(run.runId))!.status !== 'running');
        assert.equal(
          (await store.getRun(run.runId))!.status,
          'completed',
          JSON.stringify(await store.getRun(run.runId)),
        );
        assert.equal((await store.getRun(run.runId))!.permissionMode, 'full');
        assert.equal(await store.getCommandPreference(), bash.id);
        assert.deepEqual(
          handles.map((item) => item.record.permissionMode),
          ['full', 'auto', 'full', 'request'],
        );
        const message = await store.getMessage(run.outputMessageId);
        assert.equal(
          message!.parts.filter((part) => part.tool?.errorCode === 'SHELL_ENVIRONMENT_CHANGED')
            .length,
          1,
        );
        assert.equal((await store.listCommands({ sessionId: 'session' })).length, 4);
        const inspect = new DatabaseSync(join(directory, 'test.sqlite'));
        try {
          assert.equal(
            inspect.prepare('SELECT count(*) AS n FROM tool_execution_policies').get().n,
            5,
          );
          assert.throws(
            () =>
              inspect.prepare("UPDATE tool_execution_policies SET permission_mode='full'").run(),
            /tool-execution-policy-immutable/,
          );
        } finally {
          inspect.close();
        }
      } finally {
        resume.resolve();
        for (const handle of handles) handle.finish();
        await controller.dispose();
        await service.dispose();
      }
    }),
);

test(
  'Windows Git Bash 完全访问真实执行中文、子进程及退出码',
  { skip: process.platform !== 'win32' || process.arch !== 'x64', timeout: 20000 },
  async (context) =>
    fixture(
      async ({ realShells, start }) => {
        const bash = (await realShells.settings()).installations.find(
          (item) => item.dialect === 'bash',
        );
        if (!bash) {
          context.skip('本机未安装 Git Bash');
          return;
        }
        await realShells.select(bash.id);
        const selected = await realShells.forMode('full');
        const request = await start(
          {
            command:
              "printf 'BASH_FULL_OK 中文😀\\n'; uname -s; bash -c 'printf BASH_CHILD_OK'; exit 7",
            foreground_wait_ms: 0,
          },
          'full',
          selected,
        );
        assert.equal((await request.done).status, 'completed');
        const execution = await request.record();
        const tool = await request.tool();
        assert.equal(execution.permissionMode, 'full');
        assert.equal(execution.shell.dialect, 'bash');
        assert.equal(execution.exitCode, 7);
        assert.equal(execution.cleanupState, 'verified');
        const result = tool.result as CommandResult;
        assert.match(result.stdout, /BASH_FULL_OK 中文😀/);
        assert.match(result.stdout, /BASH_CHILD_OK/);
      },
      { native: true },
    ),
);

test('命令拒绝超限时限，job 拒绝跨动作参数和任意路径', () => {
  assert.equal(
    shellInputSchema.safeParse({ command: 'echo ok', timeout_ms: 99_000_000 }).success,
    false,
  );
  assert.equal(
    shellInputSchema.parse({ command: 'echo ok', foreground_wait_ms: 1 }).foreground_wait_ms,
    1000,
  );
  assert.equal(
    shellInputSchema.parse({ command: 'echo ok', foreground_wait_ms: 0 }).foreground_wait_ms,
    0,
  );
  for (const input of [
    { action: 'stop', execution_id: 'x' },
    { action: 'output', job_id: 'x', execution_id: 'y' },
    { action: 'output', execution_id: 'x', path: 'C:/' },
    { job_id: 'x', max_bytes: 1 },
    { action: 'output', execution_id: 'x', max_bytes: 8193 },
  ])
    assert.equal(jobInputSchema.safeParse(input).success, false);
});
test('执行意图先提交，前台结果落库，非零退出码不伪装成启动错误', () =>
  fixture(async ({ start, until, handles }) => {
    const request = await start({ command: 'echo test', foreground_wait_ms: 0 });
    await until(() => handles[0]);
    handles[0].stdout.write('中文😀\n');
    handles[0].stderr.write('warning\n');
    handles[0].process!.environment = {
      path: 'effective-path-after-startup',
      account: 'test-user',
      profile: 'enabled',
      profileObserved: 'unknown',
    };
    handles[0].finish(7);
    assert.equal((await request.done).status, 'completed');
    const record = await request.record();
    assert.equal(record.status, 'exited');
    assert.equal(record.exitCode, 7);
    assert.equal(record.cleanupState, 'verified');
    assert.equal(record.environment!.path, 'effective-path-after-startup');
    const tool = await request.tool();
    const result = tool.result as CommandResult;
    assert.equal(result.stdout, '中文😀\n');
    assert.equal(result.stderr, 'warning\n');
    assert.equal(result.exitCode, 7);
  }));
test('模型不能覆盖已选择的 Bash，拒绝发生在审批和进程启动之前', () =>
  fixture(async ({ start, handles, store }) => {
    const request = await start({ command: 'python --version', shell: 'pwsh' }, 'request', {
      ...snapshot,
      name: 'Git Bash',
      dialect: 'bash',
    });
    await request.done;
    const tool = await request.tool();
    assert.equal(tool.errorCode, 'SHELL_SELECTION_MISMATCH');
    assert.match(tool.errorMessage!, /Git Bash/);
    assert.equal(handles.length, 0);
    assert.equal((await store.listApprovals('session')).length, 0);
    assert.equal(await request.record(), undefined);
  }));
test('模型命令工具不提供改写用户 Shell 的参数', () => {
  const definition = createCommandTools({} as Parameters<typeof createCommandTools>[0])[0];
  assert.equal(definition.inputSchema.safeParse({ command: 'python --version' }).success, true);
  assert.equal(
    definition.inputSchema.safeParse({ command: 'python --version', shell: 'pwsh' }).success,
    false,
  );
  // 已保存的旧调用仍可读取和审计。
  assert.equal(
    shellInputSchema.safeParse({ command: 'python --version', shell: 'pwsh' }).success,
    true,
  );
});
test('前台到期移交同一个进程，后台命令与新命令独立执行', () =>
  fixture(async ({ start, until, handles, commands }) => {
    const first = await start({ command: 'server', foreground_wait_ms: 1000 });
    await until(() => handles[0]);
    assert.equal((await first.done).status, 'completed');
    const record = await first.record();
    assert.ok(record.jobId);
    assert.equal(record.status, 'running');
    assert.equal(handles[0].stopCalls, 0);
    const second = await start({ command: 'build' });
    await until(() => handles[1]);
    handles[1].finish();
    await second.done;
    assert.equal((await second.tool()).status, 'succeeded');
    assert.equal(handles.length, 2);
    await assert.rejects(
      commands.job(
        { job_id: record.jobId },
        { sessionId: 'other', signal: new AbortController().signal },
      ),
      /不属于/,
    );
    await commands.job(
      { action: 'stop', job_id: record.jobId },
      { sessionId: 'session', signal: new AbortController().signal },
    );
    assert.equal(handles[0].stopCalls, 1);
    assert.equal((await first.record()).status, 'stopped');
  }));
test('总时限触发停止，静默本身不触发停止，首次原因保留', () =>
  fixture(async ({ start, until, handles }) => {
    const request = await start({ command: 'quiet', timeout_ms: 1000, foreground_wait_ms: 0 });
    await until(() => handles[0]);
    await delay(150);
    assert.equal(handles[0].stopCalls, 0);
    await request.done;
    const record = await request.record();
    assert.equal(record.status, 'timed_out');
    assert.equal(record.terminationReason, 'timeout');
    assert.equal(record.exitCode, 137);
  }));
test('日志共享硬额度，不依赖事后轮询；UTF-8 分页、版本与流游标校验', () =>
  fixture(async ({ start, until, handles, commands }) => {
    const request = await start({ command: 'logs', foreground_wait_ms: 0 });
    await until(() => handles[0]);
    const data = '中文😀'.repeat(4000);
    handles[0].stdout.write(data);
    handles[0].finish();
    await request.done;
    const record = await request.record();
    const tool = await request.tool();
    assert.ok(Buffer.byteLength(JSON.stringify(tool.result)) <= COMMAND_MODEL_MAX_BYTES);
    assert.equal((tool.result as CommandResult).viewTruncated, true);
    let cursor: number | string | null = 0,
      whole = '';
    for (let i = 0; i < 20; i++) {
      const page = await commands.job(
        { action: 'output', execution_id: record.executionId, cursor, max_bytes: 8192 },
        { sessionId: 'session', signal: new AbortController().signal },
      );
      whole += page.stdout;
      if (!page.more) break;
      cursor = page.nextCursor;
    }
    assert.equal(whole, data);
    await assert.rejects(
      commands.job(
        { action: 'output', execution_id: record.executionId, stream: 'stderr', cursor },
        { sessionId: 'session', signal: new AbortController().signal },
      ),
      /游标/,
    );
  }));
test('64 MB 共享硬限额会终止进程，持久字节数不越界', () =>
  fixture(async ({ start, until, handles }) => {
    const request = await start({ command: 'flood', foreground_wait_ms: 0 });
    await until(() => handles[0]);
    const block = Buffer.alloc(1_000_000, 65);
    for (let i = 0; i < 70; i++) {
      handles[0].stdout.write(block);
      handles[0].stderr.write(block);
    }
    await request.done;
    const record = await request.record();
    assert.equal(record.stdoutSaved + record.stderrSaved, COMMAND_LOG_MAX_BYTES);
    assert.equal(record.captureTruncated, true);
    assert.equal(record.terminationReason, 'log_limit');
    assert.equal(handles[0].stopCalls, 1);
  }));
test('达到日志上限而未丢字节时保留真实截断事实', () =>
  fixture(async ({ start, until, handles }) => {
    const request = await start({ command: 'exact-limit', foreground_wait_ms: 0 });
    await until(() => handles[0]);
    handles[0].stdout.end(Buffer.alloc(COMMAND_LOG_MAX_BYTES, 65));
    await request.done;
    const record = await request.record();
    assert.equal(record.stdoutSaved, COMMAND_LOG_MAX_BYTES);
    assert.equal(record.stdoutBytes, COMMAND_LOG_MAX_BYTES);
    assert.equal(record.captureTruncated, false);
    assert.equal(record.terminationReason, 'log_limit');
  }));

test('结束日志的非 UTF-8 残缺字节可分页推进，替换文件拒绝旧游标', () =>
  fixture(async ({ start, until, handles, commands }) => {
    const request = await start({ command: 'binary-tail', foreground_wait_ms: 0 });
    await until(() => handles[0]);
    const raw = Buffer.from([0xff, 0x80, 0xe4]);
    handles[0].stdout.write(raw);
    handles[0].finish();
    await request.done;
    const record = await request.record();
    const page = await commands.job(
      { action: 'output', execution_id: record.executionId, cursor: 0 },
      { sessionId: 'session', signal: new AbortController().signal },
    );
    assert.equal(page.stdout, raw.toString('utf8'));
    assert.equal(page.endByte, raw.length);
    assert.equal(page.more, false);
    await rm(record.stdoutPath);
    await writeFile(record.stdoutPath, 'replacement');
    await assert.rejects(
      commands.job(
        { action: 'output', execution_id: record.executionId, cursor: page.nextCursor },
        { sessionId: 'session', signal: new AbortController().signal },
      ),
      /身份已变化/,
    );
  }));

test('停止时清理确认迟到返回未知，确认前继续占用执行器', () =>
  fixture(async ({ start, until, handles, commands }) => {
    const request = await start({
      command: 'delayed-cleanup',
      run_in_background: true,
      wait_for_output_ms: 0,
    });
    await request.done;
    const cleanup = Promise.withResolvers<boolean>();
    handles[0].process!.cleanup = () => cleanup.promise;
    try {
      handles[0].finish();
      await delay(50);
      const record = await request.record();
      const before = performance.now();
      const stopped = await commands.job(
        { action: 'stop', job_id: record.jobId! },
        { sessionId: 'session', signal: new AbortController().signal },
      );
      assert.ok(performance.now() - before < 3000);
      assert.equal(stopped.status, 'unknown');
      assert.equal(stopped.cleanupState, 'unknown');
      const blocked = await start({ command: 'cannot-start-yet' });
      await blocked.done;
      assert.equal((await blocked.tool()).errorCode, 'EXECUTOR_BUSY');
    } finally {
      cleanup.resolve(true);
    }
    await until(async () => (await request.record()).cleanupState === 'verified');
    assert.equal((await request.record()).status, 'stopped');
  }));

test('未知进程树保持租约，重启核对不会重放命令', () =>
  fixture(async ({ start, until, handles, store }) => {
    const first = await start({ command: 'unknown', foreground_wait_ms: 0 });
    await until(() => handles[0]);
    handles[0].finish(null, false);
    await first.done;
    const unknown = await first.record();
    assert.equal(unknown.status, 'unknown');
    const before = handles.length;
    await store.recoverCommands();
    assert.deepEqual(
      (await store.listCommands({ originRunId: unknown.originRunId, active: true })).map(
        ({ executionId }) => executionId,
      ),
      [unknown.executionId],
    );
    assert.deepEqual(await store.listCommands({ originRunId: 'other-run', active: true }), []);
    const second = await start({ command: 'new' });
    await second.done;
    assert.equal((await second.tool()).errorCode, 'EXECUTOR_BUSY');
    assert.equal(handles.length, before);
  }));
test(
  'Windows 原生命令保持中文和显式退出码，实际进程树退出后才释放租约',
  { skip: process.platform !== 'win32' },
  () =>
    fixture(
      async ({ start, realShells, directory }) => {
        const settings = await realShells.settings();
        const shells = settings.installations.filter((item) => item.dialect === 'pwsh');
        assert.ok(shells.length);
        // 覆盖目录探测到的全部安装，不能让开发工具自带版本掩盖商店版的进程创建差异。
        for (const shell of shells) {
          const { available: _available, reason: _reason, ...snapshot } = shell!;
          const request = await start(
            { command: '[Console]::WriteLine("中文😀"); exit 7', foreground_wait_ms: 0 },
            'full',
            snapshot,
          );
          await request.done;
          const record = await request.record();
          assert.equal(record.exitCode, 7);
          assert.equal(record.cleanupState, 'verified');
          const receipt = JSON.parse(
            await readFile(join(directory, 'control', record.executionId + '.json'), 'utf8'),
          );
          assert.equal(record.pid, receipt.pid);
          assert.match(record.processIdentity!, new RegExp(':' + record.pid + ':'));
          assert.equal(((await request.tool()).result as CommandResult).stdout.trim(), '中文😀');
        }
      },
      { native: true },
    ),
);

test(
  'Windows 执行器确认创建失败时保存失败事实，下一条命令可执行',
  { skip: process.platform !== 'win32' },
  () =>
    fixture(
      async ({ start, realShells, root }) => {
        const settings = await realShells.settings();
        const installed = settings.installations.find((item) => item.dialect === 'pwsh')!;
        const invalid = join(root, 'invalid-program.exe');
        await writeFile(invalid, 'not a Windows executable');
        const failed = await start({ command: 'cannot run', foreground_wait_ms: 0 }, 'full', {
          ...snapshot,
          file: invalid,
        });
        await failed.done;
        assert.equal((await failed.tool()).errorCode, 'SPAWN_FAILED');
        assert.match((await failed.tool()).errorMessage!, /CreateProcessW，系统错误 \d+/);
        assert.equal((await failed.record()).status, 'failed');
        assert.equal((await failed.record()).cleanupState, 'not-required');
        const { available: _available, reason: _reason, ...valid } = installed;
        const next = await start({ command: 'exit 0', foreground_wait_ms: 0 }, 'full', valid);
        await next.done;
        assert.equal((await next.record()).exitCode, 0);
      },
      { native: true },
    ),
);
test(
  'Windows 挂起进程纳管失败不执行命令，控制管道断开及截止会清理商店版进程树',
  { skip: process.platform !== 'win32', timeout: 45000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-job-startup-'));
    const catalog = createShellCatalog({
      getCommandPreference: async () => 'auto',
    } as unknown as Parameters<typeof createShellCatalog>[0]);
    const settings = await catalog.settings();
    const shell =
      settings.installations.find((item) => /\\WindowsApps\\/i.test(item.file)) ??
      settings.installations.find((item) => item.dialect === 'pwsh');
    assert.ok(shell);
    const helper = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
    const commandDeadlineMs = 8000;
    const startupWaitMs = 12000;
    try {
      for (const mode of ['assignment-failure', 'pipe-eof', 'deadline']) {
        const ready = join(directory, mode + '-ready');
        const forbidden = join(directory, mode + '-escaped');
        const status = join(directory, mode + '.json');
        const file = join(directory, mode + '.ps1');
        // 禁止写入发生在真实截止时间之后；清理完成后核对 PID，证明它不能继续执行。
        const childCommand = `Set-Content -LiteralPath ${quote(ready)} -Value $PID; Start-Sleep -Milliseconds ${commandDeadlineMs + 2500}; Set-Content -LiteralPath ${quote(forbidden)} -Value escaped`;
        const encoded = Buffer.from(childCommand, 'utf16le').toString('base64');
        const command = `Start-Process -FilePath ${quote(shell.file)} -ArgumentList '-NoProfile','-EncodedCommand','${encoded}' -WindowStyle Hidden; exit 4`;
        let script = windowsJobScript(
          shell.file,
          [...shell.args, command],
          directory,
          status,
          false,
          mode === 'deadline' ? commandDeadlineMs : 20000,
        );
        if (mode === 'assignment-failure') {
          // 只在测试脚本中使内核纳管调用失败，证明挂起的目标连第一行都没有执行。
          const source = WINDOWS_JOB_SOURCE.replace(
            'AssignProcessToJobObject(job,pi.process)',
            'AssignProcessToJobObject(IntPtr.Zero,pi.process)',
          );
          assert.notEqual(source, WINDOWS_JOB_SOURCE);
          script = script.replace(
            Buffer.from(WINDOWS_JOB_SOURCE).toString('base64'),
            Buffer.from(source).toString('base64'),
          );
        }
        await writeFile(file, script);
        const child = spawn(helper, ['-NoProfile', '-NonInteractive', '-File', file], {
          cwd: directory,
          env: commandEnvironment(),
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        child.stdout.resume();
        child.stderr.resume();
        const closed = once(child, 'close');
        let exited = false;
        void closed.then(
          () => {
            exited = true;
          },
          () => {
            exited = true;
          },
        );
        let descendantPid: number | undefined;
        try {
          if (mode !== 'assignment-failure') {
            const startupDeadline = performance.now() + startupWaitMs;
            while (performance.now() < startupDeadline) {
              const marker = await readFile(ready, 'utf8').catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null;
                throw error;
              });
              if (marker?.trim()) {
                descendantPid = Number(marker.trim());
                break;
              }
              if (exited) break;
              await delay(20);
            }
            assert.ok(
              descendantPid !== undefined &&
                Number.isSafeInteger(descendantPid) &&
                descendantPid > 0,
              `${mode}: 后代进程必须已经执行，才能验证整棵进程树的清理`,
            );
          }
          if (mode === 'pipe-eof') child.stdin.end();
          await closed;
          const receipt = JSON.parse(await readFile(status, 'utf8'));
          assert.equal(receipt.verified, true);
          if (mode === 'assignment-failure') {
            assert.equal(receipt.phase, 'failed');
            assert.equal(receipt.started, false);
            assert.equal(receipt.errorStep, 'AssignProcessToJobObject');
            assert.equal(receipt.errorCode, 6);
            assert.throws(() => process.kill(receipt.pid, 0), { code: 'ESRCH' });
            await assert.rejects(readFile(ready), { code: 'ENOENT' });
          } else {
            assert.equal(receipt.phase, 'finished');
            assert.equal(receipt.reason, mode === 'deadline' ? 'timeout' : '');
            assert.throws(() => process.kill(descendantPid!, 0), { code: 'ESRCH' });
          }
          await assert.rejects(readFile(forbidden), { code: 'ENOENT' });
        } finally {
          if (!child.stdin.writableEnded) child.stdin.end('stop\n');
          await closed;
        }
      }
      for (const mode of ['assignment-failure', 'pipe-eof', 'deadline'])
        await assert.rejects(readFile(join(directory, mode + '-escaped')), { code: 'ENOENT' });
    } finally {
      assert.ok(directory.startsWith(join(tmpdir(), 'limea-job-startup-')));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);

test(
  'Windows 受限模式在未经验证的边界前拒绝，不静默切换完全访问',
  { skip: process.platform !== 'win32' },
  () =>
    fixture(
      async ({ start, realShells }) => {
        const settings = await realShells.settings();
        const shell =
          settings.installations.find((item) => /\\WindowsApps\\/i.test(item.file)) ??
          settings.installations.find((item) => item.dialect === 'pwsh');
        const { available: _available, reason: _reason, ...snapshot } = shell!;
        const request = await start({ command: 'Write-Output hello' }, 'auto', snapshot);
        await request.done;
        const tool = await request.tool();
        assert.equal(tool.errorCode, 'SANDBOX_SCOPE_UNVERIFIED');
        assert.equal(await request.record(), undefined);
      },
      { native: true },
    ),
);
test(
  'Windows 停止会收掉父进程已经退出后的后代进程',
  // 包含真实解释器探测、启动和 4.1 秒逃逸观察，需为冷启动留出预算。
  { skip: process.platform !== 'win32', timeout: 45000 },
  () =>
    fixture(
      async ({ start, realShells, commands, root, until }) => {
        const settings = await realShells.settings();
        const shell =
          settings.installations.find((item) => /\\WindowsApps\\/i.test(item.file)) ??
          settings.installations.find((item) => item.dialect === 'pwsh');
        const { available: _available, reason: _reason, ...snapshot } = shell!;
        const marker = join(root, 'should-not-exist.txt');
        const ready = join(root, 'child-started.txt');
        const childCommand = `Set-Content -LiteralPath '${ready.replaceAll("'", "''")}' -Value $PID; Start-Sleep -Seconds 4; Set-Content -LiteralPath '${marker.replaceAll("'", "''")}' -Value escaped`;
        const encoded = Buffer.from(childCommand, 'utf16le').toString('base64');
        const request = await start(
          {
            command: `Start-Process -FilePath '${snapshot.file.replaceAll("'", "''")}' -ArgumentList '-NoProfile','-EncodedCommand','${encoded}' -WindowStyle Hidden; exit 3`,
            run_in_background: true,
            wait_for_output_ms: 0,
          },
          'full',
          snapshot,
        );
        await request.done;
        const record = await request.record();
        assert.ok(record.jobId);
        await until(() => readFile(ready, 'utf8').catch(() => null));
        await commands.job(
          { action: 'stop', job_id: record.jobId },
          { sessionId: 'session', signal: new AbortController().signal },
        );
        const final = await until(async () => {
          const value = await request.record();
          return value.cleanupState === 'verified' ? value : null;
        });
        assert.equal(final.status, 'stopped');
        await delay(4100);
        await assert.rejects(
          readFile(marker),
          (error: { code?: string }) => error.code === 'ENOENT',
        );
      },
      { native: true },
    ),
);
test(
  'MXC 技能启动握手只在最后核验通过后向宿主发送放行',
  { skip: process.platform !== 'win32', timeout: 15_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-mxc-skill-start-'));
    try {
      const canonical = await realpath(directory);
      const workspaceRoot = join(canonical, 'workspace');
      const reservedRoot = join(canonical, 'skill-staging');
      const root = join(reservedRoot, 'active');
      const hostPath = join(canonical, 'fake-host.mjs');
      await mkdir(workspaceRoot);
      await mkdir(root, { recursive: true });
      await writeFile(
        hostPath,
        `
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
const planPath = process.argv[2];
const plan = JSON.parse(await readFile(planPath));
if (plan.awaitSkillStart !== true) throw new Error('Missing skill launch barrier');
const base = { executionId: plan.executionId, logVersion: plan.logVersion };
const receipt = join(dirname(planPath), plan.executionId + '.json');
const controls = createInterface({ input: process.stdin });
const line = once(controls, 'line');
await writeFile(receipt, JSON.stringify({ ...base, phase: 'ready', pid: 0, startedAt: 0 }));
const [control] = await line;
controls.close();
process.stdin.destroy();
await writeFile(receipt + '.control', control);
await writeFile(receipt, JSON.stringify(control === 'start'
  ? { ...base, phase: 'finished', pid: process.pid, startedAt: Date.now(), exitCode: 0, verified: true }
  : { ...base, phase: 'failed', pid: 0, startedAt: 0, started: false, verified: true }));
`,
      );
      for (const active of [true, false]) {
        const now = Date.now();
        const executionId = active ? 'allowed' : 'revoked';
        const record = {
          executionId,
          logVersion: 'v',
          command: 'fixture',
          cwd: workspaceRoot,
          shell: snapshot,
          pid: null,
          startedAt: now,
          deadlineAt: now + 10_000,
        } as CommandRecord;
        let checks = 0;
        const execution = startMxcProcess(
          record,
          {
            executionId,
            runId: 'test-run',
            sessionId: 'test-session',
            permissionMode: 'auto',
            workspaceRoot,
            signal: new AbortController().signal,
            readPaths: [root],
            skillResources: {
              reservedRoot,
              readRoots: [root],
              async recheck() {
                checks++;
                if (!active) throw new CommandError('INVALID_SCOPE');
              },
            },
          },
          {
            controlDirectory: canonical,
            hostPath,
            resources: canonical,
            srtHelper: 'unused',
            environment: {},
          },
        );
        if (active) assert.equal((await (await execution).ended).exitCode, 0);
        else await assert.rejects(execution, { code: 'INVALID_SCOPE' });
        assert.equal(checks, 1);
        assert.equal(
          await readFile(join(canonical, `${executionId}.json.control`), 'utf8'),
          active ? 'start' : 'stop',
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);

test('请求审批拒绝不启动命令，额外授权使后台移交保持前台', () =>
  fixture(async ({ start, until, store, permissions, handles, directory }) => {
    const request = await start({ command: 'confirm' }, 'request');
    const pending = await until(async () => (await store.listApprovals('session'))[0]);
    assert.equal(pending.kind, 'command');
    await permissions.decide({ approvalId: pending.request.approvalId, approved: false });
    await request.done;
    assert.equal(handles.length, 0);
    assert.equal((await request.tool()).status, 'failed');
    const outside = join(directory, 'outside');
    await mkdir(outside);
    const temporary = await start(
      {
        command: 'temporary',
        access: { directories: [{ path: outside, mode: 'read' }] },
        foreground_wait_ms: 1000,
      },
      'auto',
    );
    const grant = await until(async () => (await store.listApprovals('session'))[0]);
    assert.equal(grant.kind, 'directory');
    assert.equal(grant.origin, undefined, '模型声明的授权不标注为拦截来源');
    await permissions.decide({ approvalId: grant.request.approvalId, approved: true });
    await until(() => handles[0]);
    assert.deepEqual(handles[0].scope.readPaths, [grant.path]);
    assert.deepEqual(handles[0].scope.writePaths, []);
    assert.equal(handles[0].scope.hasTemporaryGrants, true);
    await delay(1100);
    assert.equal((await temporary.record()).jobId, null);
    handles[0].finish();
    await temporary.done;
    const denied = await start(
      {
        command: 'background',
        run_in_background: true,
        access: { directories: [{ path: outside, mode: 'read' }] },
      },
      'auto',
    );
    const second = await until(async () => (await store.listApprovals('session'))[0]);
    await permissions.decide({ approvalId: second.request.approvalId, approved: true });
    await denied.done;
    assert.equal((await denied.tool()).errorCode, 'BACKGROUND_SCOPE_UNSUPPORTED');
    assert.equal(handles.length, 1);
  }));

test('技能副本只在当前前台命令中可读，审批后失效时不启动', async () => {
  let reservedRoot: string;
  let currentRoot: string;
  let active = true;
  await fixture(
    async ({ start, until, store, permissions, handles, root }) => {
      const declare = (path = currentRoot, mode: 'read' | 'write' = 'read') => ({
        directories: [{ path, mode }],
      });
      const ordinary = await start({ command: 'ordinary' }, 'auto');
      const initial = await until(() => handles[0]);
      assert.deepEqual(initial.scope.skillResources?.readRoots, []);
      assert.equal(initial.scope.hasTemporaryGrants, false);
      initial.finish();
      await ordinary.done;

      for (const input of [
        { access: declare(reservedRoot) },
        { access: declare(join(reservedRoot, 'other-run')) },
        { access: declare(join(currentRoot, 'references')) },
        { access: declare(currentRoot, 'write') },
        {
          access: {
            directories: [...declare().directories, ...declare(currentRoot, 'write').directories],
          },
        },
        { cwd: currentRoot, access: declare() },
      ]) {
        const denied = await start({ command: 'denied', ...input }, 'request');
        await denied.done;
        assert.equal((await denied.tool()).errorCode, 'INVALID_SCOPE');
        assert.equal(await denied.record(), undefined);
        assert.deepEqual(await store.listApprovals('session'), []);
      }
      for (const input of [{ run_in_background: true }, { completion_policy: 'detached' }]) {
        const denied = await start({ command: 'background', access: declare(), ...input }, 'auto');
        await denied.done;
        assert.equal((await denied.tool()).errorCode, 'BACKGROUND_SCOPE_UNSUPPORTED');
      }

      const revoked = await start({ command: 'revoked', access: declare() }, 'request');
      const pending = await until(async () => (await store.listApprovals('session'))[0]);
      assert.equal(pending.kind, 'command');
      assert.equal(pending.path, await realpath(root));
      active = false;
      await permissions.decide({ approvalId: pending.request.approvalId, approved: true });
      await revoked.done;
      assert.equal((await revoked.tool()).errorCode, 'INVALID_SCOPE');
      assert.equal((await revoked.record()).status, 'failed');
      assert.equal(handles.length, 1);

      active = true;
      const read = await start(
        { command: 'read', access: declare(), foreground_wait_ms: 1000 },
        'auto',
      );
      const handle = await until(() => handles[1]);
      assert.deepEqual(handle.scope.readPaths, [currentRoot]);
      assert.deepEqual(handle.scope.writePaths, []);
      assert.deepEqual(handle.scope.skillResources?.readRoots, [currentRoot]);
      assert.equal(handle.scope.hasTemporaryGrants, true);
      assert.deepEqual(await store.listRunScopes(read.run.runId), []);
      await delay(1100);
      assert.equal((await read.record()).jobId, null);
      handle.finish();
      await read.done;
    },
    {
      async skillResources(directory) {
        reservedRoot = join(await realpath(directory), 'skill-staging');
        currentRoot = join(reservedRoot, 'current-run');
        await mkdir(join(currentRoot, 'references'), { recursive: true });
        await mkdir(join(reservedRoot, 'other-run'));
        const isProtected = (path: string) =>
          path === reservedRoot || path.startsWith(reservedRoot + sep);
        return {
          reservedRoot,
          isProtected,
          overlapsProtected: (path) => isProtected(path) || reservedRoot.startsWith(path + sep),
          readableRoot: async () => undefined,
          resolveCommandReadRoot: async (_runId, path) =>
            active && path === currentRoot ? currentRoot : undefined,
        };
      },
    },
  );
});

test('受限命令被沙箱拦截后按推断路径出目录批准卡，批准对本轮后续命令生效', () =>
  fixture(async ({ start, until, store, permissions, handles, directory }) => {
    const outside = join(directory, 'blocked-outside');
    await mkdir(outside);
    const target = join(outside, 'secret.txt');
    await writeFile(target, 'secret');
    const denied =
      'Get-Content : Access to the path is denied.\r\n    + CategoryInfo          : PermissionDenied: (:String) [Get-Content], UnauthorizedAccessException\r\n';
    // 批准：工具结果保留原始输出，notice 说明已批准并由模型按需重跑。
    const first = await start(
      { command: `Get-Content '${target}'`, foreground_wait_ms: 0 },
      'auto',
    );
    await until(() => handles[0]);
    handles[0].stderr.write(denied);
    handles[0].finish(1);
    const card = await until(async () => (await store.listApprovals('session'))[0]);
    assert.equal(card.kind, 'directory');
    assert.equal(card.accessMode, 'read');
    assert.equal(card.origin, 'sandbox-block');
    assert.equal(card.path, await realpath(outside));
    await permissions.decide({ approvalId: card.request.approvalId, approved: true });
    await first.done;
    const approved = (await first.tool()).result as CommandResult;
    assert.equal(approved.exitCode, 1);
    assert.match(approved.stderr, /PermissionDenied/);
    assert.match(approved.notice ?? '', /用户已批准访问/);
    assert.ok(approved.notice?.includes(card.path));
    // 同一运行内的后续准入读到授权，不再出卡。
    const scopes = await store.listRunScopes(first.run.runId);
    assert.ok(scopes.some((s) => s.kind === 'directory' && s.path === card.path));

    // 拒绝：notice 说明拒绝，不得绕开。
    const second = await start(
      { command: `Set-Content '${join(outside, 'new.txt')}' x`, foreground_wait_ms: 0 },
      'auto',
    );
    await until(() => handles[1]);
    handles[1].stderr.write(denied);
    handles[1].finish(1);
    const writeCard = await until(async () => (await store.listApprovals('session'))[0]);
    assert.equal(writeCard.accessMode, 'write');
    await permissions.decide({ approvalId: writeCard.request.approvalId, approved: false });
    await second.done;
    assert.match(((await second.tool()).result as CommandResult).notice ?? '', /用户拒绝访问/);

    // 正常失败与推断不到路径：不出卡。
    const missing = await start(
      { command: `Get-Content '.\\missing.txt'`, foreground_wait_ms: 0 },
      'auto',
    );
    await until(() => handles[2]);
    handles[2].stderr.write(
      'Get-Content : Cannot find path.\r\n    + CategoryInfo          : ObjectNotFound: (:String) [Get-Content], ItemNotFoundException\r\n',
    );
    handles[2].finish(1);
    await missing.done;
    assert.equal(((await missing.tool()).result as CommandResult).notice, undefined);
    const indirect = await start({ command: 'Get-Content $p', foreground_wait_ms: 0 }, 'auto');
    await until(() => handles[3]);
    handles[3].stderr.write(denied);
    handles[3].finish(1);
    await indirect.done;
    assert.match(
      ((await indirect.tool()).result as CommandResult).notice ?? '',
      /access\.directories/,
    );
    assert.equal((await store.listApprovals('session')).length, 0);
  }));

test('完全访问档位的命令失败不触发拦截出卡', () =>
  fixture(async ({ start, until, store, handles, directory }) => {
    const target = join(directory, 'full-outside', 'secret.txt');
    const request = await start(
      { command: `Get-Content '${target}'`, foreground_wait_ms: 0 },
      'full',
    );
    await until(() => handles[0]);
    handles[0].stderr.write(
      '    + CategoryInfo          : PermissionDenied: (:String) [Get-Content]\r\n',
    );
    handles[0].finish(1);
    await request.done;
    assert.equal(((await request.tool()).result as CommandResult).notice, undefined);
    assert.equal((await store.listApprovals('session')).length, 0);
  }));

test('沙箱维护与命令启动互斥，正在执行的命令阻止维护', () =>
  fixture(async ({ commands, start, handles, until }) => {
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const maintenance = commands.maintain(async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    const blocked = await start({ command: 'blocked', foreground_wait_ms: 0 });
    await blocked.done;
    assert.equal(handles.length, 0);
    assert.equal((await blocked.tool()).errorCode, 'EXECUTOR_BUSY');
    release.resolve();
    await maintenance;
    const active = await start({
      command: 'active',
      run_in_background: true,
      wait_for_output_ms: 0,
    });
    await active.done;
    await assert.rejects(
      commands.maintain(async () => {}),
      /sandbox-executor-busy/,
    );
    handles[0].finish();
    await until(async () => (await active.record()).cleanupState === 'verified');
  }));
test('后台完成仅持久记录，不再自动新开通知运行', () =>
  fixture(async ({ store, runs, commands, handles, until }) => {
    let modelSteps = 0;
    const chat = createChatService({
      conversations: store,
      runs,
      commands,
      createModelDriver: () => ({
        toolsSupported: true,
        async *stream(input) {
          if (modelSteps++ === 0) {
            yield { type: 'tool-input-start', id: 'notice-tool', name: 'shell' };
            yield {
              type: 'tool-call',
              id: 'notice-tool',
              name: 'shell',
              input: { command: 'background', run_in_background: true, wait_for_output_ms: 0 },
            };
            yield { type: 'finish', toolCalls: true };
          } else {
            yield { type: 'text-start', id: 'reply' };
            yield {
              type: 'text-delta',
              id: 'reply',
              delta: (input.messages.at(-1)!.content as string).includes('Application command')
                ? '任务已完成'
                : '后台已开始',
            };
            yield { type: 'text-end', id: 'reply' };
            yield { type: 'finish' };
          }
        },
      }),
    });
    try {
      await chat.startRun(
        {
          sessionId: 'session',
          requestKey: 'notice-user',
          content: '开始',
          permissionMode: 'full',
        },
        { offeringId: 'test', apiKey: 'test' },
      );
      await until(async () => {
        const r = (await store.listCommands({ sessionId: 'session' }))[0];
        return r?.jobId ? r : null;
      });
      await until(async () => !(await store.getActiveRun('session')));
      handles[0].finish();
      const record = await until(async () => {
        const r = (await store.listCommands({ sessionId: 'session' }))[0];
        return r.notification === 'pending' ? r : null;
      });
      const count = (await store.listMessages({ sessionId: 'session', limit: 100 })).items.length;
      chat.notifyCommands('session');
      await delay(200);
      const saved = await store.getCommand({
        sessionId: 'session',
        executionId: record.executionId,
      });
      assert.equal(saved!.deliveryRunId, null);
      assert.equal(
        (await store.listMessages({ sessionId: 'session', limit: 100 })).items.length,
        count,
      );
    } finally {
      await chat.dispose();
    }
  }));

test('lifecycle: required completion waits in original run and consumes once', async () => {
  await fixture(
    async (f) => {
      const task = await f.start({
        command: 'build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      await f.until(async () => (await f.store.commandRunState({ runId: task.run.runId })).waiting);
      assert.equal((await f.store.getRun(task.run.runId))!.status, 'running');
      await f.store.commandUserAction({
        action: 'steer',
        sessionId: 'session',
        requestId: 'steer-once',
        content: 'check the result',
      });
      await f.until(async () =>
        (await f.store.commandResultHistory(task.run.runId)).some((x) =>
          x.text.includes('check the result'),
        ),
      );
      f.handles[0]!.finish(7);
      assert.equal((await task.done).status, 'completed');
      const history = await f.store.commandResultHistory(task.run.runId);
      assert.equal(history.filter((x) => x.text.includes('exitCode')).length, 1);
      assert.equal((await task.record()).notification, 'suppressed');
      assert.equal((await f.store.commandDependencies(task.run.runId)).length, 0);
      assert.equal(await f.store.getActiveRun('session'), null);
    },
    { coordinated: true },
  );
});

test('lifecycle: detached service coexists with finite work and survives originating run', async () => {
  await fixture(
    async (f) => {
      const service = await f.start({
        command: 'serve',
        completion_policy: 'detached',
        wait_for_output_ms: 0,
      });
      assert.equal((await service.done).status, 'completed');
      assert.equal((await service.record()).deadlineAt, null);
      assert.equal(f.handles[0]!.stopCalls, 0);
      const build = await f.start({
        command: 'build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      await f.until(() => f.handles.length === 2);
      f.handles[1]!.finish();
      assert.equal((await build.done).status, 'completed');
      assert.equal(f.handles[0]!.stopCalls, 0);
      await f.commands.job(
        { action: 'stop', job_id: (await service.record()).jobId! },
        { sessionId: 'session', signal: new AbortController().signal },
      );
      assert.equal((await service.record()).status, 'stopped');
    },
    { coordinated: true },
  );
});

test('lifecycle: explicit release is durable, preserves deadline and survives cancel', async () => {
  await fixture(
    async (f) => {
      const task = await f.start({
        command: 'build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      await f.until(async () => (await f.store.commandRunState({ runId: task.run.runId })).waiting);
      const record = await task.record();
      const input = {
        action: 'release-end' as const,
        runId: task.run.runId,
        sessionId: 'session',
        requestId: 'release-once',
        executionIds: [record.executionId],
        content: 'next task',
      };
      await f.store.commandUserAction(input);
      await f.store.commandUserAction(input);
      f.runs.cancel(task.run.runId);
      await task.done;
      await f.commands.cancelOrigin(task.run.runId);
      assert.equal(f.handles[0]!.stopCalls, 0);
      assert.equal((await task.record()).deadlineAt, record.deadlineAt);
      assert.equal((await task.record()).completionPolicy, 'detached');
      const view = await f.store.commandUserAction({ action: 'snapshot', sessionId: 'session' });
      assert.deepEqual(view.queued, [{ requestId: 'release-once', content: 'next task' }]);
      await assert.rejects(f.store.commandUserAction({ ...input, content: 'changed' }));
    },
    { coordinated: true },
  );
});

test('lifecycle: finite bounds and explicit no deadline are distinct', () => {
  assert.equal(
    shellInputSchema.safeParse({ command: 'build', timeout_ms: 1800001 }).success,
    false,
  );
  assert.equal(
    shellInputSchema.parse({ command: 'serve', completion_policy: 'detached', timeout_ms: null })
      .timeout_ms,
    null,
  );
  assert.equal(jobInputSchema.safeParse({ job_id: 'job', action: 'detach' }).success, false);
  assert.equal(
    jobInputSchema.safeParse({ job_id: 'job', action: 'detach', reason: 'keep service' }).success,
    true,
  );
});

test('lifecycle: failed model run cleans required process but not detached process', async () => {
  await fixture(
    async (f) => {
      const task = await f.start({
        command: 'build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      assert.equal((await task.done).status, 'failed');
      assert.ok(f.handles[0]!.stopCalls > 0);
      assert.equal((await task.record()).status, 'stopped');
    },
    { coordinated: true, modelFailure: true },
  );
});

test('lifecycle: result delivery and tool result rollback together on storage failure', async () => {
  await fixture(async (f) => {
    const raw = new DatabaseSync(join(f.directory, 'test.sqlite'));
    try {
      raw.exec(
        "CREATE TRIGGER reject_delivery BEFORE INSERT ON command_result_deliveries BEGIN SELECT RAISE(ABORT,'injected delivery failure'); END",
      );
      const task = await f.start({ command: 'build', foreground_wait_ms: 0 });
      await f.until(() => f.handles[0]);
      f.handles[0]!.finish();
      await task.done;
      assert.notEqual((await task.tool()).status, 'succeeded');
      assert.equal(
        raw.prepare('SELECT count(*) AS n FROM command_result_deliveries').get()!['n'],
        0,
      );
      assert.equal((await task.record()).notification, 'none');
      raw.exec('DROP TRIGGER reject_delivery');
    } finally {
      raw.close();
    }
  });
});

test('lifecycle: observation transaction rollback and retry retain a single durable result', async () => {
  await fixture(async (f) => {
    const task = await f.start({
      command: 'build',
      run_in_background: true,
      wait_for_output_ms: 0,
    });
    await task.done;
    f.handles[0]!.finish(3);
    await f.until(async () => (await task.record()).status === 'exited');
    const raw = new DatabaseSync(join(f.directory, 'test.sqlite'));
    try {
      // Keep this synthetic original run active solely to exercise the repository transaction.
      raw
        .prepare("UPDATE runs SET status='running',finished_at=NULL WHERE run_id=?")
        .run(task.run.runId);
      raw.exec(
        "CREATE TRIGGER reject_consumption BEFORE UPDATE OF notification ON command_executions WHEN NEW.notification='suppressed' BEGIN SELECT RAISE(ABORT,'injected consumption failure'); END",
      );
      const input = { runId: task.run.runId, stepId: 'delivery-step', beforePartOrdinal: 3 };
      await assert.rejects(f.store.deliverCommandResults(input));
      assert.equal(raw.prepare('SELECT count(*) n FROM command_result_deliveries').get()!['n'], 0);
      assert.equal((await task.record()).notification, 'pending');
      raw.exec('DROP TRIGGER reject_consumption');
      const delivered = await f.store.deliverCommandResults(input);
      assert.equal(delivered.length, 1);
      assert.equal((await f.store.deliverCommandResults(input)).length, 1);
      assert.equal(raw.prepare('SELECT count(*) n FROM command_result_deliveries').get()!['n'], 1);
      assert.equal((await task.record()).notification, 'suppressed');
      assert.equal((await f.store.commandResultHistory(task.run.runId)).length, 1);
      raw
        .prepare("UPDATE runs SET status='completed',finished_at=1 WHERE run_id=?")
        .run(task.run.runId);
    } finally {
      raw.close();
    }
  });
});

test('lifecycle: bounded capacity across sessions and released slots', async () => {
  await fixture(async (f) => {
    f.db.store.createSession({ sessionId: 'second', title: 'second' });
    f.db.store.createSession({ sessionId: 'third', title: 'third' });
    const jobs = [];
    for (const sessionId of ['session', 'second']) {
      for (let i = 0; i < 4; i++) {
        const task = await f.start(
          { command: 'service', completion_policy: 'detached', wait_for_output_ms: 0 },
          'full',
          snapshot,
          sessionId,
        );
        await task.done;
        jobs.push(await task.record());
      }
      if (sessionId === 'session') {
        const rejected = await f.start({
          command: 'over session limit',
          completion_policy: 'detached',
          wait_for_output_ms: 0,
        });
        await rejected.done;
        assert.equal(f.starts, 4);
        assert.equal(await rejected.record(), undefined);
      }
    }
    const rejected = await f.start(
      { command: 'over global limit', completion_policy: 'detached', wait_for_output_ms: 0 },
      'full',
      snapshot,
      'third',
    );
    await rejected.done;
    assert.equal(f.starts, 8);
    assert.equal(await rejected.record(), undefined);
    await f.commands.control(
      { sessionId: 'session', input: { action: 'stop', job_id: jobs[0]!.jobId! } },
      new AbortController().signal,
    );
    const allowed = await f.start(
      { command: 'released slot', completion_policy: 'detached', wait_for_output_ms: 0 },
      'full',
      snapshot,
      'third',
    );
    await allowed.done;
    assert.equal(f.starts, 9);
    await assert.rejects(
      f.commands.control(
        {
          sessionId: 'third',
          input: { action: 'detach', job_id: jobs[1]!.jobId!, reason: 'wrong session' },
        },
        new AbortController().signal,
      ),
    );
  });
});

test('lifecycle: command and child events share a gate without closing either inbox early', async () => {
  await fixture(
    async (f) => {
      f.db.store.changeSubagentSettings({ action: 'configure', settings: { enabled: true } });
      const task = await f.start({
        command: 'build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      await f.until(async () => (await f.store.commandRunState({ runId: task.run.runId })).waiting);
      f.db.store.createAgentTask({
        taskId: 'child-task',
        agentId: 'agent',
        rootSessionId: 'session',
        childSessionId: 'child-session',
        parentRunId: task.run.runId,
        childRunId: null,
        executionId: 'spawn-execution',
        title: 'child',
        task: 'check',
        preset: DEFAULT_SUBAGENT_SETTINGS.presets[0]!,
        modelId: null,
        status: 'queued',
        stopRequested: false,
        createdAt: Date.now(),
        finishedAt: null,
        result: null,
        errorCode: null,
      });
      f.handles[0]!.finish();
      await f.until(async () => (await f.store.commandResultHistory(task.run.runId)).length === 1);
      assert.equal((await f.store.getRun(task.run.runId))!.status, 'running');
      assert.equal(
        (await f.store.commandRunState({ runId: task.run.runId, close: true })).closed,
        false,
      );
      f.db.store.addAgentEvent({
        runId: task.run.runId,
        kind: 'steer',
        text: 'parent remains reachable',
        requestKey: 'parent-steer',
      });
      await f.until(() =>
        f.db.store
          .readAgentEvents({ runId: task.run.runId, delivered: true })
          .some((e) => e.text === 'parent remains reachable'),
      );
      assert.equal((await f.store.getRun(task.run.runId))!.status, 'running');
      f.db.store.finishAgentTask({
        taskId: 'child-task',
        status: 'completed',
        result: 'CHILD_RESULT',
      });
      assert.equal((await task.done).status, 'completed');
      assert.ok(
        f.db.store
          .readAgentEvents({ runId: task.run.runId, delivered: true })
          .some((e) => e.text.includes('CHILD_RESULT')),
      );
      assert.equal((await f.store.commandRunState({ runId: task.run.runId })).closed, true);
    },
    { coordinated: true },
  );
});

test('lifecycle: detached deadline remains absent past old limit and failure leaves it alive', async () => {
  await fixture(
    async (f) => {
      const task = await f.start({
        command: 'service',
        completion_policy: 'detached',
        wait_for_output_ms: 0,
      });
      assert.equal((await task.done).status, 'failed');
      const original = await task.record();
      assert.equal(original.deadlineAt, null);
      const now = Date.now;
      try {
        Date.now = () => original.startedAt + 31 * 60_000;
        const current = await f.commands.control(
          { sessionId: 'session', input: { action: 'status', job_id: original.jobId! } },
          new AbortController().signal,
        );
        assert.equal(current.status, 'running');
        assert.equal(f.handles[0]!.stopCalls, 0);
      } finally {
        Date.now = now;
      }
    },
    { coordinated: true, modelFailure: true },
  );
});

test('lifecycle: active and unread records survive the ordinary history window', async () => {
  await fixture(async (f) => {
    const task = await f.start({
      command: 'long service',
      completion_policy: 'detached',
      wait_for_output_ms: 0,
    });
    await task.done;
    const service = await task.record();
    const raw = new DatabaseSync(join(f.directory, 'test.sqlite'));
    try {
      raw.exec('PRAGMA foreign_keys=ON');
      const columns = raw
        .prepare('PRAGMA table_info(tool_executions)')
        .all()
        .map((r) => String(r['name']));
      const names = columns.map((c) => '"' + c + '"');
      const cloneTool = raw.prepare(
        `INSERT INTO tool_executions(${names.join(',')}) SELECT ${columns.map((c) => (['execution_id', 'call_id', 'part_id'].includes(c) ? '?' : '"' + c + '"')).join(',')} FROM tool_executions WHERE execution_id=?`,
      );
      const insert = raw.prepare(
        'INSERT INTO command_executions(execution_id,session_id,origin_run_id,job_id,status,cleanup_state,revision,finished_at,notification,payload) VALUES(?,?,?,?,?,?,?,?,?,?)',
      );
      const add = (executionId: string, patch: Partial<CommandRecord> = {}) => {
        cloneTool.run(executionId, executionId, executionId, service.executionId);
        const r = {
          ...service,
          executionId,
          jobId: executionId,
          status: 'exited',
          cleanupState: 'verified',
          exitCode: 0,
          finishedAt: Date.now(),
          notification: 'suppressed',
          ...patch,
        } as CommandRecord;
        insert.run(
          executionId,
          r.sessionId,
          r.originRunId,
          r.jobId,
          r.status,
          r.cleanupState,
          r.revision,
          r.finishedAt,
          r.notification,
          JSON.stringify(r),
        );
      };
      raw.exec('BEGIN IMMEDIATE');
      add('old-failed', { status: 'failed', exitCode: 7 });
      add('old-read-failed', { status: 'failed', exitCode: 7, noticeReadAt: 1 });
      add('old-unknown', { status: 'unknown', cleanupState: 'unknown', noticeReadAt: 1 });
      add('old-required', { status: 'stopped', completionPolicy: 'required', exitCode: 137 });
      raw.prepare("UPDATE runs SET status='failed' WHERE run_id=?").run(task.run.runId);
      for (let i = 0; i < 1005; i++) add('history-' + i);
      raw.exec('COMMIT');
      let view = await f.store.commandUserAction({ action: 'snapshot', sessionId: 'session' });
      assert.equal(view.records.length, 24);
      assert.ok(view.historyCursor);
      const seen = new Set(view.records.map((r) => r.executionId));
      let cursor = view.historyCursor;
      while (cursor) {
        const page = await f.store.commandUserAction({
          action: 'snapshot',
          sessionId: 'session',
          before: cursor,
        });
        assert.ok(page.records.length <= 20);
        for (const record of page.records) {
          assert.equal(
            seen.has(record.executionId),
            false,
            'history pages must not repeat records',
          );
          seen.add(record.executionId);
        }
        cursor = page.historyCursor;
      }
      assert.equal(seen.size, 1010, 'all retained and ordinary history remain reachable');
      for (const id of [service.executionId, 'old-failed', 'old-unknown', 'old-required'])
        assert.ok(
          view.records.some((r) => r.executionId === id),
          id,
        );
      assert.equal(
        view.records.some((r) => r.executionId === 'old-read-failed'),
        false,
      );
      assert.equal(
        view.records.some((r) => r.executionId === 'history-0'),
        false,
      );
      f.handles[0]!.finish(7);
      await f.until(
        async () =>
          (await f.store.getCommand({ sessionId: 'session', executionId: service.executionId }))
            ?.status === 'exited',
      );
      view = await f.store.commandUserAction({ action: 'snapshot', sessionId: 'session' });
      assert.equal(view.records.find((r) => r.executionId === service.executionId)?.exitCode, 7);
      await f.store.commandUserAction({
        action: 'read',
        sessionId: 'session',
        executionId: service.executionId,
      });
      view = await f.store.commandUserAction({ action: 'snapshot', sessionId: 'session' });
      assert.equal(
        view.records.some((r) => r.executionId === service.executionId),
        false,
        'acknowledged terminal result may leave the history window',
      );
      assert.deepEqual(
        (await f.store.commandUserAction({ action: 'snapshot', sessionId: 'other' })).records,
        [],
      );
      assert.equal(raw.prepare('PRAGMA foreign_key_check').all().length, 0);
    } finally {
      raw.close();
    }
  });
});

test('lifecycle: reading uncertainty does not acknowledge a later confirmed failure', async () => {
  await fixture(async (f) => {
    const task = await f.start({
      command: 'uncertain service',
      completion_policy: 'detached',
      wait_for_output_ms: 0,
    });
    await task.done;
    f.handles[0]!.finish(7, false);
    await f.until(async () => (await task.record()).status === 'unknown');
    const initial = await task.record();
    await f.store.commandUserAction({
      action: 'read',
      sessionId: 'session',
      executionId: initial.executionId,
    });
    const read = await task.record();
    assert.ok(read.noticeReadAt);
    const saved = await f.store.saveCommand({ record: read, expectedRevision: read.revision });
    assert.equal(saved.resultVersion, read.resultVersion);
    assert.equal(saved.noticeReadAt, read.noticeReadAt, 'same result should remain read');
    await f.store.recoverCommands();
    const recovered = await task.record();
    assert.equal(recovered.resultVersion, read.resultVersion);
    assert.equal(
      recovered.noticeReadAt,
      read.noticeReadAt,
      'repeated uncertainty on restart is not a new result',
    );
    const failed = await f.store.saveCommand({
      record: {
        ...recovered,
        status: 'exited',
        cleanupState: 'verified',
        exitCode: 7,
        finishedAt: Date.now(),
      },
      expectedRevision: recovered.revision,
    });
    assert.notEqual(failed.resultVersion, read.resultVersion);
    assert.equal(failed.noticeReadAt, null);
    const view = await f.store.commandUserAction({ action: 'snapshot', sessionId: 'session' });
    assert.ok(
      view.records.some(
        (r) => r.executionId === failed.executionId && r.exitCode === 7 && !r.noticeReadAt,
      ),
    );
    await f.store.commandUserAction({
      action: 'read',
      sessionId: 'session',
      executionId: failed.executionId,
    });
    assert.ok((await task.record()).noticeReadAt);
  });
});

test('lifecycle: release-end tolerates completion after commit, rejects stale runs and real cancellation failures', async () => {
  await fixture(
    async (f) => {
      const task = await f.start({
        command: 'build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      await f.until(async () => (await f.store.commandRunState({ runId: task.run.runId })).waiting);
      const record = await task.record();
      const input = {
        action: 'release-end' as const,
        sessionId: 'session',
        runId: task.run.runId,
        requestId: 'release-race',
        executionIds: [record.executionId],
        content: 'next',
      };
      await performCommandUserAction(
        f.store,
        async (runId) => {
          assert.equal(runId, task.run.runId);
          assert.equal((await task.record()).completionPolicy, 'detached');
          f.handles[0]!.finish();
          await task.done;
          throw Object.assign(new Error('already finished'), { code: 'run-not-active' });
        },
        input,
      );
      assert.equal(
        (await f.store.commandUserAction({ action: 'snapshot', sessionId: 'session' })).queued
          .length,
        1,
      );
      // An empty selection is useful after all selected jobs ended, but must target a run.
      await f.store.commandUserAction({
        ...input,
        requestId: 'empty-ended',
        executionIds: [],
        content: '',
      });
      const newer = await f.start({
        command: 'next build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      await f.until(
        async () => (await f.store.commandRunState({ runId: newer.run.runId })).waiting,
      );
      await assert.rejects(
        f.store.commandUserAction({ ...input, requestId: 'stale-empty', executionIds: [] }),
        { detail: { code: 'run-changed', message: '当前运行已改变，请重新操作' } },
      );
      let cancelled = false;
      await performCommandUserAction(
        f.store,
        async () => {
          cancelled = true;
        },
        input,
      );
      assert.equal(cancelled, false, 'retry must not cancel a newer run');
      const failure = new Error('cleanup unavailable');
      await assert.rejects(
        performCommandUserAction(
          f.store,
          async () => {
            throw failure;
          },
          { ...input, runId: newer.run.runId, requestId: 'new-empty', executionIds: [] },
        ),
        failure,
      );
      f.handles[1]!.finish();
      await newer.done;
    },
    { coordinated: true },
  );
});

test('lifecycle: steady waiting performs no writes and snapshots do not reserve the writer', async () => {
  await fixture(
    async (f) => {
      const task = await f.start({
        command: 'build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      await f.until(async () => (await f.store.commandRunState({ runId: task.run.runId })).waiting);
      const raw = new DatabaseSync(join(f.directory, 'test.sqlite'));
      try {
        raw.exec(`CREATE TABLE wait_writes(value INTEGER);
        CREATE TRIGGER count_command_wait AFTER UPDATE ON command_run_state BEGIN INSERT INTO wait_writes VALUES(1); END;
        CREATE TRIGGER count_agent_wait AFTER UPDATE ON subagent_waits BEGIN INSERT INTO wait_writes VALUES(1); END;`);
        await delay(350);
        assert.equal(raw.prepare('SELECT count(*) AS n FROM wait_writes').get()!['n'], 0);
        raw.exec('BEGIN IMMEDIATE');
        try {
          assert.equal(f.db.store.commandRunState({ runId: task.run.runId }).waiting, true);
          assert.equal(
            f.db.store.commandUserAction({ action: 'snapshot', sessionId: 'session' }).runId,
            task.run.runId,
          );
        } finally {
          raw.exec('ROLLBACK');
        }
        f.handles[0]!.finish();
        await task.done;
        assert.equal((await f.store.commandRunState({ runId: task.run.runId })).waiting, false);
      } finally {
        raw.close();
      }
    },
    { coordinated: true },
  );
});

test('lifecycle: legacy successful suppressed results receive a durable readable notice', async () => {
  await fixture(async (f) => {
    const task = await f.start({
      command: 'legacy result',
      completion_policy: 'detached',
      wait_for_output_ms: 0,
    });
    await task.done;
    f.handles[0]!.finish();
    await f.until(async () => (await task.record()).status === 'exited');
    const raw = new DatabaseSync(join(f.directory, 'test.sqlite'));
    try {
      raw
        .prepare(
          "UPDATE command_executions SET notification='suppressed',payload=json_remove(json_set(payload,'$.notification','suppressed'),'$.completionPolicy') WHERE execution_id=?",
        )
        .run((await task.record()).executionId);
      const sql = await readFile(
        resolve('src/infrastructure/database/migrations/0051_command_legacy_notices.sql'),
        'utf8',
      );
      raw.exec(sql);
      let view = await f.store.commandUserAction({ action: 'snapshot', sessionId: 'session' });
      const legacy = view.records[0]!;
      assert.equal(legacy.legacyNotice, true);
      assert.equal(legacy.exitCode, 0);
      assert.equal(legacy.completionPolicy, undefined);
      await f.store.commandUserAction({
        action: 'read',
        sessionId: 'session',
        executionId: legacy.executionId,
      });
      raw.exec(sql);
      view = await f.store.commandUserAction({ action: 'snapshot', sessionId: 'session' });
      assert.ok(view.records[0]!.noticeReadAt);
      assert.equal((await f.store.listCommands({ pendingNotifications: true })).length, 0);
    } finally {
      raw.close();
    }
  });
});

test('lifecycle: concurrent detach during progress persistence does not stop the service', async () => {
  await fixture(
    async (f) => {
      const task = await f.start({
        command: 'build',
        run_in_background: true,
        wait_for_output_ms: 0,
      });
      await f.until(async () => (await f.store.commandRunState({ runId: task.run.runId })).waiting);
      const record = await task.record();
      const save = f.store.saveCommand;
      let injected = false;
      f.store.saveCommand = async (input) => {
        if (
          !injected &&
          input.record.executionId === record.executionId &&
          input.record.status === 'running'
        ) {
          injected = true;
          await f.store.detachCommand({
            sessionId: 'session',
            executionId: record.executionId,
            requestId: 'race-detach',
            actor: 'user',
            reason: 'preserve service',
          });
        }
        return save(input);
      };
      await f.until(() => injected);
      await task.done;
      await delay(350);
      assert.equal((await task.record()).completionPolicy, 'detached');
      assert.equal((await task.record()).status, 'running');
      assert.equal((await task.record()).terminationReason, null);
      assert.equal(f.handles[0]!.stopCalls, 0);
      f.handles[0]!.finish();
      await f.until(async () => (await task.record()).status === 'exited');
      assert.equal((await task.record()).exitCode, 0);
    },
    { coordinated: true },
  );
});

test('reconcileUnknown 双槽合并不会吞掉在途落盘回执，且遇并发已读版本冲突能重读收敛', () =>
  fixture(async ({ start, driver, directory, commands, store, handles }) => {
    const originalStart = driver.start;
    driver.start = async () => {
      throw new CommandError('SPAWN_UNCONFIRMED');
    };
    const failed = await start({ command: 'slow powershell' }, 'full');
    await failed.done;
    driver.start = originalStart;
    const stuck = await failed.record();
    assert.equal(stuck.status, 'unknown');
    assert.equal(stuck.cleanupState, 'unknown');

    const control = join(directory, 'control');
    const native = createCommandProcessDriver({
      controlDirectory: control,
      readBootTime: async () => stuck.startedAt - 10_000,
    });
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    let bumpedRead = false;
    driver.reconcile = async (record) => {
      calls++;
      if (calls === 1) {
        // 模拟首轮核对尚未看到迟到回执，在途期间磁盘才落盘。
        await gate.promise;
        return null;
      }
      const proof = await native.reconcile!(record);
      if (proof && !bumpedRead) {
        // 模拟用户在核对完成、写库之前点击已读导致 revision 递增。
        bumpedRead = true;
        await store.commandUserAction({
          action: 'read',
          sessionId: record.sessionId,
          executionId: record.executionId,
        });
      }
      return proof;
    };

    const firstPass = commands.reconcile();
    await delay(20);
    // 在首轮核对进行中写出迟到的已核实完成回执。
    await writeFile(
      join(control, stuck.executionId + '.json'),
      JSON.stringify({
        phase: 'finished',
        reason: '',
        verified: true,
        startedAt: stuck.startedAt + 30_000,
        pid: 68384,
        exitCode: 137,
      }),
    );
    const secondPass = commands.reconcile();
    gate.resolve();
    await Promise.all([firstPass, secondPass]);

    assert.equal(calls, 2, '在途期间并发请求的核对必须补跑新一轮，不能被首轮空结果吞掉');
    assert.equal(bumpedRead, true);
    const recovered = await failed.record();
    assert.equal(recovered.status, 'failed');
    assert.equal(recovered.cleanupState, 'verified');
    assert.equal(recovered.pid, 68384);
    assert.equal(recovered.exitCode, 137);
    assert.equal(recovered.terminationReason, 'SPAWN_UNCONFIRMED');
    assert.equal((await store.listCommands({ active: true })).length, 0);

    // 解封后新命令立即可以执行，不再阻塞。
    const next = await start({ command: 'echo ok' }, 'full');
    await delay(30);
    handles.at(-1)!.finish();
    await next.done;
    assert.equal((await next.record()).status, 'exited');
  }));

test('工作区写锁与回退门禁：未确认命令区分 shell 与写工具报错，迟到回执落盘后即时核对放行', () =>
  fixture(async ({ start, driver, directory, commands, store, handles }) => {
    const originalStart = driver.start;
    driver.start = async () => {
      throw new CommandError('SPAWN_UNCONFIRMED');
    };
    const failed = await start({ command: 'blocked command' }, 'full');
    await failed.done;
    driver.start = originalStart;
    const stuck = await failed.record();
    const control = join(directory, 'control');
    const native = createCommandProcessDriver({
      controlDirectory: control,
      readBootTime: async () => stuck.startedAt - 10_000,
    });
    driver.reconcile = native.reconcile;

    // 1. 回执尚未落盘时：shell 放行给 commands.shell() 报 EXECUTOR_BUSY；Write/Edit 与回退报带明确原因的错误。
    await assertWorkspaceWriteAllowed({
      store,
      commands,
      toolName: 'shell',
      workspaceId: stuck.workspaceId,
      signal: new AbortController().signal,
    });
    const busyShell = await start({ command: 'preview' }, 'full');
    await busyShell.done;
    assert.equal((await busyShell.tool()).errorCode, 'EXECUTOR_BUSY');
    assert.match((await busyShell.tool()).errorMessage!, /当前会话的执行或清理结果尚未确认/);

    await assert.rejects(
      assertWorkspaceWriteAllowed({
        store,
        commands,
        toolName: 'Edit',
        workspaceId: stuck.workspaceId,
        signal: new AbortController().signal,
      }),
      (error: unknown) =>
        error instanceof FileReadError &&
        error.code === 'subagent-command-owns-workspace' &&
        /尚未确认/.test(error.detail ?? ''),
    );
    await assert.rejects(
      assertFileRewindAllowed({ store, commands }),
      (error: unknown) =>
        error instanceof FileReadError &&
        error.code === 'subagent-command-owns-workspace' &&
        /尚未确认/.test(error.detail ?? ''),
    );

    // 2. 迟到回执落盘后：Write/Edit 门禁直接触发即时核对并放行，无需等待 60 秒定时器。
    await writeFile(
      join(control, stuck.executionId + '.json'),
      JSON.stringify({
        phase: 'finished',
        reason: '',
        verified: true,
        startedAt: stuck.startedAt + 12_000,
        pid: 4242,
        exitCode: 137,
      }),
    );
    await assertWorkspaceWriteAllowed({
      store,
      commands,
      toolName: 'Write',
      workspaceId: stuck.workspaceId,
      signal: new AbortController().signal,
    });
    await assertFileRewindAllowed({ store, commands });
    assert.equal((await failed.record()).cleanupState, 'verified');

    // 3. 活跃运行中的命令占用同一工作区时：Write/Edit 报错说明为“正在运行”，非“尚未确认”。
    const running = await start(
      { command: 'dev server', run_in_background: true, wait_for_output_ms: 0 },
      'full',
    );
    await running.done;
    const activeRecord = await running.record();
    await assert.rejects(
      assertWorkspaceWriteAllowed({
        store,
        commands,
        toolName: 'Write',
        workspaceId: activeRecord.workspaceId,
        signal: new AbortController().signal,
      }),
      (error: unknown) =>
        error instanceof FileReadError &&
        error.code === 'subagent-command-owns-workspace' &&
        /正在运行/.test(error.detail ?? ''),
    );
    handles.at(-1)!.finish();
    await delay(50);
  }));

test(
  'Windows 完全访问启动前收到停止信号时同步中止且不执行目标命令',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-win-stop-before-start-'));
    try {
      const helper = join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      );
      const marker = join(directory, 'must-not-exist.txt');
      const status = join(directory, 'status.json');
      const scriptPath = join(directory, 'run.ps1');
      const script = windowsJobScript(
        process.execPath,
        ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`],
        directory,
        status,
        false,
        10_000,
      );
      await writeFile(scriptPath, script, 'utf8');
      const child = spawn(
        helper,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', scriptPath],
        {
          cwd: directory,
          env: commandEnvironment(),
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      child.stdout.resume();
      child.stderr.resume();
      // 模拟宿主等待超时：在 PowerShell 完成 Add-Type 前发送 stop 并关闭控制管道。
      child.stdin.end('stop\n');
      const [code] = (await once(child, 'close')) as [number | null];
      assert.equal(code, 125);
      assert.equal(existsSync(marker), false, '启动前已停止时不得启动或恢复目标命令');
      const receipt = JSON.parse(await readFile(status, 'utf8')) as {
        phase?: string;
        started?: boolean;
        verified?: boolean;
        errorStep?: string;
      };
      assert.equal(receipt.phase, 'failed');
      assert.equal(receipt.started, false);
      assert.equal(receipt.verified, true);
      assert.equal(receipt.errorStep, 'CancelledBeforeStart');
    } finally {
      assert.ok(directory.startsWith(join(tmpdir(), 'limea-win-stop-before-start-')));
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test('完全访问 running 遗留回执的只读控制器退出核对：支持存量与精确创建时间、严拒错配且不短路整机重启', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-full-controller-exit-'));
  const baseTime = Date.now() - 60_000;
  let bootedAt: number | null = baseTime - 5_000;
  const states = new Map<number, WindowsProcessState>();
  const driver = createCommandProcessDriver({
    controlDirectory: directory,
    readBootTime: async () => bootedAt,
    probeWindowsProcess: (pid) => states.get(pid) ?? { status: 'unknown' },
  });
  const baseRecord = {
    executionId: 'exec-running',
    logVersion: 'log-v2',
    permissionMode: 'full',
    policyVersion: 'windows-job-v2',
    status: 'unknown',
    pid: 50552,
    processIdentity: `windows-job:29304:50552:${baseTime}:log-v2`,
    startedAt: baseTime,
    finishedAt: null,
  } as unknown as CommandRecord;
  const receiptFile = join(directory, 'exec-running.json');
  const scriptFile = join(directory, 'exec-running.ps1');
  try {
    // 1. 存量 running 回执（无 controllerCreationTime/childCreationTime）：控制器仍存活时拒绝恢复
    await writeFile(scriptFile, 'Write-Output "running"');
    await writeFile(
      receiptFile,
      JSON.stringify({ phase: 'running', startedAt: baseTime, pid: 50552 }),
    );
    states.set(29304, {
      status: 'alive',
      creationTimeMs: baseTime - 500,
      creationFileTime: '134000000000000000',
    });
    states.set(50552, { status: 'gone' });
    assert.equal(await driver.reconcile!(baseRecord), null);

    // 2. 存量 running 回执：控制器与子进程均已退出时核实恢复并清理 .ps1
    states.set(29304, { status: 'gone' });
    states.set(50552, { status: 'gone' });
    assert.deepEqual(await driver.reconcile!(baseRecord), {
      exitCode: null,
      treeExited: true,
      cleanupVerified: true,
      reason: 'EXECUTION_UNKNOWN_CONTROLLER_EXITED',
    });
    assert.equal(existsSync(scriptFile), false, '控制器退出核实后应清理残留 .ps1');

    // 3. 存量 running 回执：同 PID 被晚于 startedAt + 5s 的新进程复用时同样判定已退出
    states.set(29304, {
      status: 'alive',
      creationTimeMs: baseTime + 6_000,
      creationFileTime: '134000000060000000',
    });
    states.set(50552, { status: 'gone' });
    assert.deepEqual(await driver.reconcile!(baseRecord), {
      exitCode: null,
      treeExited: true,
      cleanupVerified: true,
      reason: 'EXECUTION_UNKNOWN_CONTROLLER_EXITED',
    });

    // 4. 新版 running 回执带精确 FILETIME：匹配则认为仍存活，不匹配（即使 1ms 内复用）立即判定已退出
    await writeFile(
      receiptFile,
      JSON.stringify({
        phase: 'running',
        startedAt: baseTime,
        pid: 50552,
        controllerPid: 29304,
        controllerCreationTime: '134000000000000001',
        childCreationTime: '134000000000000002',
      }),
    );
    states.set(29304, {
      status: 'alive',
      creationTimeMs: baseTime,
      creationFileTime: '134000000000000001',
    });
    states.set(50552, { status: 'gone' });
    assert.equal(await driver.reconcile!(baseRecord), null);

    states.set(29304, {
      status: 'alive',
      creationTimeMs: baseTime + 1,
      creationFileTime: '134000000000010001',
    });
    states.set(50552, {
      status: 'alive',
      creationTimeMs: baseTime + 1,
      creationFileTime: '134000000000010002',
    });
    assert.deepEqual(await driver.reconcile!(baseRecord), {
      exitCode: null,
      treeExited: true,
      cleanupVerified: true,
      reason: 'EXECUTION_UNKNOWN_CONTROLLER_EXITED',
    });

    // 5. 非法新增字段或身份错配必须 fail-closed 返回 null，且即使整机已重启也不落入 readBootTime
    bootedAt = baseTime + 40_000;
    states.set(29304, { status: 'gone' });
    states.set(50552, { status: 'gone' });
    for (const invalid of [
      { phase: 'running', startedAt: baseTime, pid: 99999 },
      { phase: 'running', startedAt: baseTime + 1, pid: 50552 },
      { phase: 'running', startedAt: baseTime, pid: 50552, controllerPid: 11111 },
      { phase: 'running', startedAt: baseTime, pid: 50552, controllerPid: 0xffffffff + 1 },
      { phase: 'running', startedAt: baseTime, pid: 50552, controllerCreationTime: '0' },
      { phase: 'running', startedAt: baseTime, pid: 50552, controllerCreationTime: '' },
      { phase: 'running', startedAt: baseTime, pid: 50552, controllerCreationTime: null },
      { phase: 'running', startedAt: baseTime, pid: 50552, childCreationTime: 'bad' },
    ]) {
      await writeFile(receiptFile, JSON.stringify(invalid));
      assert.equal(await driver.reconcile!(baseRecord), null);
    }

    // 6. controllerPid === commandPid 或越界 PID 不触发控制器退出核对（但合法 running 回执可继续走整机重启）
    await writeFile(
      receiptFile,
      JSON.stringify({ phase: 'running', startedAt: baseTime, pid: 50552 }),
    );
    bootedAt = baseTime - 5_000;
    const samePidRecord = {
      ...baseRecord,
      processIdentity: `windows-job:50552:50552:${baseTime}:log-v2`,
    } as unknown as CommandRecord;
    assert.equal(await driver.reconcile!(samePidRecord), null);

    // 7. 探针返回 unknown（如重启后 PID 被高权限系统进程复用）时不短路，仍走整机重启兜底
    states.set(29304, { status: 'unknown' });
    states.set(50552, { status: 'unknown' });
    bootedAt = baseTime + 40_000;
    const rebooted = await driver.reconcile!(baseRecord);
    assert.equal(rebooted?.treeExited, true);
    assert.equal(rebooted?.cleanupVerified, true);
    assert.equal(rebooted?.reason, 'EXECUTION_UNKNOWN_AFTER_SYSTEM_RESTART');
  } finally {
    assert.ok(directory.startsWith(join(tmpdir(), 'limea-full-controller-exit-')));
    await rm(directory, { recursive: true, force: true });
  }
});

test('完全访问后台服务崩溃重启后经控制器退出核对解封，沙箱维护 maintain 不再报 sandbox-executor-busy', () =>
  fixture(async ({ start, directory, store, handles }) => {
    const running = await start(
      {
        command: 'python -m http.server 4173',
        completion_policy: 'detached',
        wait_for_output_ms: 0,
      },
      'full',
    );
    await running.done;
    const record = await running.record();
    // 先结束旧进程内句柄，再将数据库还原为崩溃前 running 状态，模拟新进程重启恢复。
    handles.at(-1)!.finish();
    await delay(80);
    const control = join(directory, 'control');
    const controllerPid = 29304;
    const commandPid = record.pid!;
    const current = await running.record();
    const raw = new DatabaseSync(join(directory, 'test.sqlite'));
    try {
      const crashed = {
        ...record,
        status: 'running',
        cleanupState: 'pending',
        finishedAt: null,
        exitCode: null,
        terminationReason: null,
        policyVersion: 'windows-job-v2',
        processIdentity: `windows-job:${controllerPid}:${commandPid}:${record.startedAt}:${record.logVersion}`,
        revision: current.revision + 1,
      };
      raw
        .prepare(
          "UPDATE command_executions SET status='running',cleanup_state='pending',finished_at=NULL,revision=?,payload=? WHERE execution_id=?",
        )
        .run(crashed.revision, JSON.stringify(crashed), record.executionId);
    } finally {
      raw.close();
    }
    await writeFile(
      join(control, record.executionId + '.json'),
      JSON.stringify({ phase: 'running', startedAt: record.startedAt, pid: commandPid }),
    );

    const native = createCommandProcessDriver({
      controlDirectory: control,
      readBootTime: async () => record.startedAt - 10_000,
      probeWindowsProcess: () => ({ status: 'gone' }),
    });
    const restarted = createCommandService({
      store,
      driver: native,
      logs: createCommandLogs(join(directory, 'logs')),
      shells: createShellCatalog(store),
      controlDirectory: control,
    });
    try {
      await restarted.initialize();
      const maintained = await restarted.maintain(async () => 'sandbox-ready');
      assert.equal(maintained, 'sandbox-ready');
      const recovered = await running.record();
      assert.equal(recovered.status, 'failed');
      assert.equal(recovered.cleanupState, 'verified');
      assert.equal(recovered.terminationReason, 'EXECUTION_UNKNOWN_CONTROLLER_EXITED');
      assert.equal((await store.listCommands({ active: true })).length, 0);
    } finally {
      await restarted.dispose();
    }
  }));

test(
  'Windows 只读进程探针：当前进程返回 alive 与合法创建时间，已退出子进程返回 gone，非法 PID 返回 unknown',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async () => {
    const self = probeWindowsProcess(process.pid);
    assert.equal(self.status, 'alive');
    if (self.status === 'alive') {
      assert.ok(self.creationTimeMs > 0 && self.creationTimeMs <= Date.now());
      assert.match(self.creationFileTime, /^[1-9]\d{0,18}$/);
    }
    assert.deepEqual(probeWindowsProcess(0), { status: 'unknown' });
    assert.deepEqual(probeWindowsProcess(-1), { status: 'unknown' });
    assert.deepEqual(probeWindowsProcess(0xffffffff + 1), { status: 'unknown' });

    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const pid = child.pid!;
    assert.ok(pid > 0);
    await once(child, 'close');
    const after = probeWindowsProcess(pid);
    assert.ok(
      after.status === 'gone' ||
        (after.status === 'alive' && after.creationTimeMs >= Date.now() - 5_000),
    );
  },
);
