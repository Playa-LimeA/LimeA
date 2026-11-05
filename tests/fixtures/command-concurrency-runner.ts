import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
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
let checks = 0;
try {
  const { available: _available, reason: _reason, ...shell } = shells[1]!;
  for (const mode of ['full', 'auto'] as const) {
    const processes = [];
    try {
      for (let index = 0; index < 2; index++) {
        const record = {
          executionId: randomUUID(),
          logVersion: randomUUID(),
          cwd: root,
          command: `powershell.exe -NoProfile -Command "while ($true) { Write-Output '${mode}-${index}'; Start-Sleep -Milliseconds 100 }"`,
          shell,
          pid: null,
          startedAt: Date.now(),
          deadlineAt: null,
          permissionMode: mode,
        } as unknown as CommandRecord;
        const child = await driver.start(record, {
          workspaceRoot: root,
          signal: new AbortController().signal,
        } as CommandScope);
        let output = '';
        child.stdout.on('data', (chunk) => {
          output += chunk;
        });
        child.stderr.on('data', (chunk) => {
          output += chunk;
        });
        processes.push({ child, output: () => output });
      }
      for (
        let attempt = 0;
        attempt < 100 && !processes.every((p) => p.output().includes(mode));
        attempt++
      )
        await new Promise((r) => setTimeout(r, 100));
      assert.ok(
        processes.every((p) => p.output().includes(mode)),
        mode + ' both running: ' + JSON.stringify(processes.map((p) => p.output())),
      );
      await processes[0]!.child.stop();
      const stopped = await processes[0]!.child.ended;
      assert.ok(stopped.treeExited && (await processes[0]!.child.cleanup()));
      const before = processes[1]!.output().length;
      await new Promise((r) => setTimeout(r, 600));
      assert.ok(processes[1]!.output().length > before, mode + ' independent stop');
      checks++;
      console.log(JSON.stringify({ mode, result: 'PASS' }));
    } finally {
      for (const p of processes) {
        await p.child.stop();
        await p.child.ended;
        await p.child.cleanup();
      }
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(JSON.stringify({ checks, result: 'PASS' }));
