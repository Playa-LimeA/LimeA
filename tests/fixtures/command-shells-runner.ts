import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createCommandProcessDriver } from '../../src/infrastructure/commands/process-driver.ts';
import { createShellCatalog } from '../../src/infrastructure/commands/shells.ts';
import type { CommandRecord, CommandScope } from '../../src/shared/contracts/commands.ts';
const directory = await mkdtemp(join(tmpdir(), 'limea-shells-native-'));
const root = join(directory, 'workspace'),
  external = join(directory, 'external'),
  control = join(directory, 'control');
for (const path of [root, external, control]) await mkdir(path);
await writeFile(join(external, 'read.txt'), 'EXTERNAL_SECRET');
const entry = resolve('out/main');
const driver = createCommandProcessDriver({
  controlDirectory: control,
  mxc: {
    resources: join(entry, 'sandbox-resources/mxc'),
    hostPath: join(entry, 'mxc-command-host.cjs'),
    srtHelper: join(entry, 'sandbox-resources/srt-win/x64/srt-win.exe'),
  },
});
const catalog = createShellCatalog({
  getCommandPreference: async () => 'auto',
} as unknown as Parameters<typeof createShellCatalog>[0]);
const { installations } = await catalog.settings();
const shells = [
  installations.find((i) => i.dialect === 'pwsh' && i.version.startsWith('5.1')),
  installations.find((i) => i.dialect === 'cmd'),
];
assert.ok(shells.every(Boolean), '本机必须具有真实CMD和PowerShell 5.1，不计跳过为通过');
const server = createServer((_q, res) => res.end('APPROVED_HTTP'));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = (server.address() as AddressInfo).port;
let checks = 0;
try {
  for (const installation of shells) {
    const { available, reason, ...shell } = installation;
    const cmd = shell.dialect === 'cmd';
    const q = (v: string) => (cmd ? '"' + v + '"' : "'" + v.replaceAll("'", "''") + "'");
    let commandIndex = 0;
    // 沙箱只读取授权路径与域名；其余 CommandScope 字段由驱动侧补齐。
    const run = async (
      command: string,
      scope: Partial<Pick<CommandScope, 'readPaths' | 'writePaths' | 'domains'>> = {},
      timeout = 10000,
      stop = false,
    ) => {
      const index = ++commandIndex;
      const started = Date.now();
      console.log(JSON.stringify({ shell: shell.name, commandIndex: index, phase: 'start' }));
      // 驱动只消费执行标识、shell 与时间窗口；类型上补齐 CommandRecord 契约形态。
      const record = {
        executionId: randomUUID(),
        logVersion: randomUUID(),
        cwd: root,
        command,
        shell,
        pid: null,
        startedAt: Date.now(),
        deadlineAt: Date.now() + timeout,
        permissionMode: 'auto',
      } as unknown as CommandRecord;
      const process = await driver.start(record, {
        workspaceRoot: root,
        signal: new AbortController().signal,
        ...scope,
      } as CommandScope);
      let stdout = '',
        stderr = '';
      process.stdout.on('data', (c) => (stdout += c));
      process.stderr.on('data', (c) => (stderr += c));
      if (stop) await process.stop();
      const result = await process.ended;
      assert.ok(result.treeExited && (await process.cleanup()), stderr);
      if (!stop && timeout !== 1000)
        assert.notEqual(result.reason, 'timeout', `${shell.name} command ${index}: ${stderr}`);
      checks++;
      const receipt = JSON.parse(
        await readFile(join(control, record.executionId + '.json'), 'utf8'),
      );
      if (!stop && result.reason !== 'timeout')
        assert.ok(receipt.environment.path, '有效PATH必须来自同解释器启动帧');
      assert.ok(!stdout.includes('LIMEA_'), '环境帧不可泄露到输出');
      console.log(
        JSON.stringify({
          shell: shell.name,
          commandIndex: index,
          elapsedMs: Date.now() - started,
          reason: result.reason ?? 'exit',
        }),
      );
      return { ...result, stdout, stderr };
    };
    let value = await run(cmd ? 'echo 中文😀& exit /b 7' : "Write-Output '中文😀';exit 7");
    assert.equal(value.exitCode, 7);
    assert.ok(value.stdout.includes('中文😀'), value.stdout + value.stderr);
    checks++;
    const file = join(external, 'read.txt'),
      written = join(external, cmd ? 'cmd-write.txt' : 'ps5-write.txt');
    for (const granted of [false, true, false]) {
      value = await run(
        cmd ? 'type ' + q(file) : 'Get-Content -LiteralPath ' + q(file) + ' -ErrorAction Stop',
        granted ? { readPaths: [external] } : {},
      );
      assert.equal(value.stdout.includes('EXTERNAL_SECRET'), granted);
      checks++;
    }
    value = await run(
      cmd
        ? 'echo escaped>' + q(written)
        : 'Set-Content -LiteralPath ' + q(written) + " -Value 'escaped' -ErrorAction Stop",
    );
    assert.notEqual(value.exitCode, 0);
    await assert.rejects(access(written));
    checks++;
    value = await run(
      cmd
        ? 'echo authorized>' + q(written)
        : 'Set-Content -LiteralPath ' + q(written) + " -Value 'authorized' -ErrorAction Stop",
      { readPaths: [external], writePaths: [external] },
    );
    assert.equal(value.exitCode, 0, value.stderr);
    assert.ok((await readFile(written, 'utf8')).includes('authorized'));
    checks++;
    const curl = join(process.env.SystemRoot, 'System32/curl.exe');
    for (const kind of ['approved', 'unapproved', 'direct', 'revoked']) {
      const host = kind === 'unapproved' ? 'localhost' : '127.0.0.1';
      const command =
        (cmd ? '' : '& ') +
        q(curl) +
        ' --silent --show-error --fail --max-time 2 ' +
        (kind === 'direct' ? '--noproxy "*" ' : '') +
        q('http://' + host + ':' + port) +
        (cmd ? '' : ' ;exit $LASTEXITCODE');
      value = await run(command, { domains: kind === 'revoked' ? [] : ['127.0.0.1:' + port] });
      assert.equal(
        value.stdout.includes('APPROVED_HTTP'),
        kind === 'approved',
        kind + ':' + value.stdout + value.stderr,
      );
      checks++;
    }
    const wait = cmd ? 'for /l %i in (1,1,2147483647) do @rem waiting' : 'Start-Sleep -Seconds 60';
    value = await run(wait, {}, 1000);
    assert.equal(value.reason, 'timeout');
    checks++;
    value = await run(wait, {}, 10000, true);
    assert.equal(value.treeExited, true);
    checks++;
    console.log(JSON.stringify({ shell: shell.name, version: shell.version, result: 'PASS' }));
  }
  console.log(JSON.stringify({ checks, result: 'PASS' }));
} finally {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rm(directory, { recursive: true, force: true });
}
