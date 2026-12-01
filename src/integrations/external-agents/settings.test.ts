import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createExternalAgentSettings } from './settings.ts';

const unsupported = process.platform !== 'win32' || process.arch !== 'x64';

test(
  'pins the Node and CLI entry behind a registered npm shim',
  { skip: unsupported },
  async (t) => {
    const fixture = await mkdtemp(join(tmpdir(), 'limea-external-agent-settings-'));
    const previousAppData = process.env.APPDATA;
    process.env.APPDATA = fixture;
    t.after(async () => {
      if (previousAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = previousAppData;
      await rm(fixture, { recursive: true, force: true });
    });

    const npm = join(fixture, 'npm');
    const pkg = join(npm, 'node_modules', '@deepseek-ai', 'dsh');
    await mkdir(join(pkg, 'lib'), { recursive: true });
    const wrapper = join(npm, 'dsh.ps1');
    const node = join(npm, 'node.exe');
    const entry = join(pkg, 'lib', 'bin.js');
    await writeFile(wrapper, 'throw "The application must not run this wrapper"');
    await writeFile(node, 'fixture node');
    await writeFile(entry, 'fixture entry');
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh', bin: { dsh: 'lib/bin.js' } }),
    );

    const launched: Array<{
      executable: string;
      prefix: readonly string[];
      args: readonly string[];
    }> = [];
    const settings = createExternalAgentSettings(join(fixture, 'data'), {
      async probe(launch, args) {
        launched.push({ executable: launch.executable, prefix: launch.prefix, args });
        return { stdout: 'dsh 0.2.2', stderr: '' };
      },
    });
    const status = await settings.update('deepseek', wrapper);
    assert.equal(status.availability, 'available');
    assert.deepEqual(launched, [
      { executable: await realpath(node), prefix: [await realpath(entry)], args: ['--version'] },
    ]);
    const first = await settings.resolve('deepseek');
    assert.equal(await settings.hasRevision('deepseek', first.revision), true);
    await settings.update('deepseek', wrapper);
    assert.equal((await settings.resolve('deepseek')).revision, first.revision);

    await writeFile(entry, 'replaced fixture entry');
    await assert.rejects(settings.resolve('deepseek', first.revision), /executable-changed/);
    await settings.update('deepseek', wrapper);
    const second = await settings.resolve('deepseek');
    assert.notEqual(second.revision, first.revision);
    await writeFile(node, 'replaced fixture node');
    await assert.rejects(settings.resolve('deepseek', second.revision), /executable-changed/);
  },
);

test(
  'refuses an arbitrary PowerShell file with an agent name without probing it',
  { skip: unsupported },
  async (t) => {
    const fixture = await mkdtemp(join(tmpdir(), 'limea-unknown-agent-shim-'));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const wrapper = join(fixture, 'codex.ps1');
    await writeFile(wrapper, 'throw "Untrusted installation layout"');
    const settings = createExternalAgentSettings(join(fixture, 'data'), {
      async probe() {
        assert.fail('the executable must be rejected before probing');
      },
    });
    await assert.rejects(settings.update('codex', wrapper), /launcher-unsupported/);
    assert.equal((await settings.refresh('codex')).availability, 'missing');
  },
);
