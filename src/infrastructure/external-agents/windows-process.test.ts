import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  readWindowsAgentExit,
  startWindowsAgentProcess,
  WindowsAgentNotStartedError,
  WindowsAgentStartError,
  type WindowsAgentIdentity,
} from './windows-process.ts';

const nativeWindows = {
  skip: process.platform !== 'win32' || process.arch !== 'x64',
  timeout: 40_000,
};

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'LimeA 外部进程 '));
  const program = join(directory, '模拟程序.cjs');
  const controlDirectory = join(directory, 'control');
  const marker = join(directory, '模拟程序已执行');
  const launchId = randomUUID();
  await writeFile(
    program,
    String.raw`
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
writeFileSync(process.argv[2], 'started');
const descendant = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
descendant.unref();
process.stdout.write(JSON.stringify({ ready: true, descendant: descendant.pid }) + '\r\n');
if (process.argv[3] === 'exit') process.exit(0);
if (process.argv[3] === 'keep-alive') setInterval(() => {}, 1000);
const input = createInterface({ input: process.stdin });
input.on('line', (text) => {
  process.stdout.write(JSON.stringify({ text }) + '\r\n');
  process.stderr.write('stderr-单独\n');
});
`,
  );
  return {
    directory,
    marker,
    options: {
      executable: process.execPath,
      args: [program, marker],
      cwd: directory,
      env: process.env,
      nativeResources: resolve('node_modules/.cache/limea-command-native/win32-x64'),
      controlDirectory,
      launchId,
    },
    cleanup: () => rm(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 50 }),
  };
}

function assertGone(pid: number) {
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
}

test(
  'classifies failures before spawning the guardian as known non-starts',
  nativeWindows,
  async () => {
    const f = await fixture();
    try {
      const options = {
        ...f.options,
        persistIdentity: async () => assert.fail('guardian should not provide identity'),
      };
      const controller = new AbortController();
      const abortReason = new Error('fixture cancelled before spawn');
      controller.abort(abortReason);
      await assert.rejects(
        startWindowsAgentProcess({ ...options, launchId: randomUUID(), signal: controller.signal }),
        (error: unknown) =>
          error instanceof WindowsAgentNotStartedError && error.cause === abortReason,
      );
      await assert.rejects(
        startWindowsAgentProcess({
          ...options,
          launchId: randomUUID(),
          nativeResources: f.directory,
        }),
        WindowsAgentNotStartedError,
      );
      await assert.rejects(
        startWindowsAgentProcess({ ...options, launchId: randomUUID(), args: ['invalid\0arg'] }),
        (error: unknown) =>
          error instanceof WindowsAgentNotStartedError && error.cause instanceof TypeError,
      );
      await assert.rejects(access(f.marker), { code: 'ENOENT' });
    } finally {
      await f.cleanup();
    }
  },
);

test(
  'holds execution until identity is saved, carries separate streams and stops descendants',
  nativeWindows,
  async () => {
    const f = await fixture();
    const ready = Promise.withResolvers<WindowsAgentIdentity>();
    const saved = Promise.withResolvers<void>();
    const launching = startWindowsAgentProcess({
      ...f.options,
      async persistIdentity(identity) {
        ready.resolve(identity);
        await saved.promise;
      },
    });
    void launching.catch((error) => ready.reject(error));
    try {
      const identity = await ready.promise;
      await assert.rejects(access(f.marker), { code: 'ENOENT' });
      await assert.rejects(
        startWindowsAgentProcess({ ...f.options, persistIdentity: async () => {} }),
        (error: unknown) => error instanceof WindowsAgentStartError && !error.exit.treeExited,
      );
      saved.resolve();
      const agent = await launching;
      try {
        assert.deepEqual(agent.identity, identity);
        const lines = createInterface({ input: agent.stdout, crlfDelay: Infinity })[
          Symbol.asyncIterator
        ]();
        const hello = JSON.parse((await lines.next()).value);
        assert.equal(hello.ready, true);
        const stderr = once(agent.stderr, 'data');
        const content = Buffer.from('单独的标准输入\r\n');
        agent.stdin.write(content.subarray(0, 1));
        agent.stdin.write(content.subarray(1));
        assert.deepEqual(JSON.parse((await lines.next()).value), { text: '单独的标准输入' });
        assert.equal(String((await stderr)[0]), 'stderr-单独\n');
        const receipt = await agent.stop();
        assert.equal(receipt.treeExited, true);
        assert.equal(receipt.reason, 'stopped');
        assertGone(hello.descendant);
        assertGone(identity.targetPid);
        assert.deepEqual(await agent.stop(), receipt);
        assert.deepEqual(
          await readWindowsAgentExit(f.options.controlDirectory, identity.launchId, identity),
          receipt,
        );
        assert.equal(
          await readWindowsAgentExit(f.options.controlDirectory, identity.launchId, {
            ...identity,
            targetPid: identity.targetPid + 1,
          }),
          null,
        );
        assert.equal(
          await readWindowsAgentExit(
            f.options.controlDirectory,
            identity.launchId,
            JSON.parse('null') as WindowsAgentIdentity,
          ),
          null,
        );
      } finally {
        await agent.stop();
      }
    } finally {
      saved.resolve();
      await f.cleanup();
    }
  },
);

test(
  'an identity persistence failure never resumes the suspended process',
  nativeWindows,
  async () => {
    const f = await fixture();
    try {
      await assert.rejects(
        startWindowsAgentProcess({
          ...f.options,
          async persistIdentity() {
            throw new Error('fixture could not save launch identity');
          },
        }),
        (error: unknown) => {
          assert.ok(error instanceof WindowsAgentStartError);
          assert.equal(error.exit.treeExited, true);
          if (!error.exit.treeExited) return false;
          assert.equal(error.exit.released, false);
          assert.equal(error.exit.reason, 'stopped');
          assert.ok(error.exit.identity);
          assertGone(error.exit.identity.targetPid);
          return true;
        },
      );
      await assert.rejects(access(f.marker), { code: 'ENOENT' });
    } finally {
      await f.cleanup();
    }
  },
);

test(
  'a guardian crash before release leaves no running target and no verified receipt',
  nativeWindows,
  async () => {
    const f = await fixture();
    let created: WindowsAgentIdentity | undefined;
    try {
      await assert.rejects(
        startWindowsAgentProcess({
          ...f.options,
          async persistIdentity(identity) {
            created = identity;
            process.kill(identity.controllerPid);
            await delay(150);
          },
        }),
        (error: unknown) => {
          assert.ok(error instanceof WindowsAgentStartError);
          assert.equal(error.exit.treeExited, false);
          assert.equal(error.exit.reason, 'unknown');
          return true;
        },
      );
      assert.ok(created);
      assertGone(created.targetPid);
      await assert.rejects(access(f.marker), { code: 'ENOENT' });
      assert.equal(
        await readWindowsAgentExit(f.options.controlDirectory, created.launchId, created),
        null,
      );
    } finally {
      await f.cleanup();
    }
  },
);

test('root exit still reaps an independently running descendant', nativeWindows, async () => {
  const f = await fixture();
  try {
    const agent = await startWindowsAgentProcess({
      ...f.options,
      args: [...f.options.args, 'exit'],
      persistIdentity: async () => {},
    });
    try {
      const lines = createInterface({ input: agent.stdout })[Symbol.asyncIterator]();
      const hello = JSON.parse((await lines.next()).value);
      const receipt = await agent.exited;
      assert.equal(receipt.treeExited, true);
      assert.equal(receipt.reason, 'natural');
      assertGone(hello.descendant);
    } finally {
      await agent.stop();
    }
  } finally {
    await f.cleanup();
  }
});

test(
  'losing the host control connection reaps the job and leaves an exit receipt',
  nativeWindows,
  async () => {
    const f = await fixture();
    const host = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
import { createInterface } from 'node:readline';
import { startWindowsAgentProcess } from ${JSON.stringify(new URL('./windows-process.ts', import.meta.url).href)};
const agent = await startWindowsAgentProcess({ ...JSON.parse(process.argv[1]), persistIdentity: async () => {} });
const lines = createInterface({ input: agent.stdout })[Symbol.asyncIterator]();
console.log(JSON.stringify({ ...JSON.parse((await lines.next()).value), identity: agent.identity }));
`,
        JSON.stringify({ ...f.options, args: [...f.options.args, 'keep-alive'], env: undefined }),
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    host.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    try {
      const input = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
      const hello = await input.next();
      assert.equal(hello.done, false, stderr);
      const { identity, descendant } = JSON.parse(hello.value);
      const closed = once(host, 'close');
      assert.equal(host.kill(), true);
      await closed;
      let receipt = null;
      for (let i = 0; i < 150 && !receipt; i++) {
        receipt = await readWindowsAgentExit(
          f.options.controlDirectory,
          identity.launchId,
          identity,
        );
        if (!receipt) await delay(20);
      }
      if (!receipt) {
        const files = await readdir(f.options.controlDirectory);
        const active = [identity.controllerPid, identity.targetPid, descendant].map((pid) => {
          try {
            return process.kill(pid, 0);
          } catch {
            return false;
          }
        });
        assert.fail(JSON.stringify({ files, active, identity, descendant, stderr }));
      }
      assert.equal(receipt.reason, 'stopped');
      assertGone(descendant);
      assertGone(identity.targetPid);
    } finally {
      if (host.exitCode === null && host.signalCode === null) host.kill();
      await f.cleanup();
    }
  },
);
