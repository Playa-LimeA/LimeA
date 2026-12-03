import assert from 'node:assert/strict';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSkillResources } from './skill-resources.ts';
import {
  authorizeFileSearch,
  createFileAuthorization,
} from '../conversations/file-authorization.ts';
import type { ApproveTarget } from '../conversations/tool-approval.ts';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';

test('skill resources are pending until commit, fixed to one run, revoked and cleaned conservatively', async (t) => {
  const area = await realpath(await mkdtemp(join(tmpdir(), 'limea-active-skill-')));
  t.after(() => rm(area, { recursive: true, force: true }));
  const source = join(area, 'source');
  const workspace = join(area, 'workspace');
  await mkdir(workspace);
  await mkdir(join(source, 'references', 'nested'), { recursive: true });
  await mkdir(join(source, 'assets'));
  const body = Buffer.from('pinned skill body');
  await writeFile(join(source, 'SKILL.md'), body);
  await writeFile(join(source, 'references', 'nested', 'guide.md'), 'Pinned reference');
  await writeFile(join(source, 'assets', 'template.bin'), Buffer.from([0, 255]));
  await writeFile(join(source, 'unrelated.conf'), 'private file');
  const unsettled = new Set<string>();
  const options = {
    directory: join(area, 'staging'),
    hasUnsettledCommands: async (runId: string) => unsettled.has(runId),
  };
  const resources = createSkillResources(options);
  let enabled = true;
  const input = {
    runId: 'run-1',
    skill: { name: 'sample-skill', directory: source, source: 'user' as const },
    workspaceRoots: [workspace],
    expectedBodyBytes: body,
    signal: new AbortController().signal,
    isCurrent: async () => enabled,
  };
  assert.equal(await resources.prepare({ ...input, workspaceRoots: [area] }), undefined);
  assert.equal(
    await resources.prepare({ ...input, expectedBodyBytes: Buffer.from('different') }),
    undefined,
  );
  const version = await resources.prepare(input);
  assert.ok(version);
  const { directory } = version;
  assert.deepEqual(version.resources, { references: [], scripts: [], assets: ['template.bin'] });
  assert.equal(resources.isProtected(directory), true);
  assert.equal(resources.overlapsProtected(area), true);
  const guide = join(directory, 'references', 'nested', 'guide.md');
  assert.equal(await resources.readableRoot(input.runId, guide, input.signal), undefined);
  assert.equal(await resources.activate('foreign-run', directory), false);
  const duplicate = await resources.prepare(input);
  assert.ok(duplicate);
  assert.equal(await resources.activate(input.runId, directory), true);
  assert.equal(await resources.activate(input.runId, duplicate.directory, input.signal), false);
  assert.deepEqual(
    await resources.activeVersion(input.runId, input.skill.name, input.signal),
    version,
  );
  assert.equal(await resources.readableRoot(input.runId, guide, input.signal), directory);
  assert.equal(await resources.resolveCommandReadRoot(input.runId, guide, input.signal), undefined);
  assert.equal(
    await resources.resolveCommandReadRoot(input.runId, directory, input.signal),
    directory,
  );
  await assert.rejects(readFile(join(directory, 'unrelated.conf')), { code: 'ENOENT' });
  await writeFile(join(source, 'references', 'nested', 'guide.md'), 'Newer reference');
  assert.equal(await readFile(guide, 'utf8'), 'Pinned reference');
  const paths = createWorkspacePaths();
  const store = { listRunScopes: async () => [], getLatestReadSnapshot: async () => null };
  const auth = createFileAuthorization(store, paths, undefined, resources);
  const approved: Parameters<ApproveTarget>[0][] = [];
  const approve: ApproveTarget = async (target) => {
    approved.push(target);
  };
  const run = { runId: input.runId, sessionId: 'session', permissionMode: 'request' as const };
  const base = { workspaceRoot: workspace, signal: input.signal };
  const read = { file_path: guide };
  assert.equal((await auth.authorize(run, 'Read', read, base, approve)).approvedFile, guide);
  assert.equal((await auth.authorize(run, 'ReadImage', read, base, approve)).approvedFile, guide);
  const search = { path: join(directory, 'references'), pattern: '*.md' };
  assert.equal(
    (await authorizeFileSearch(store, paths, run, 'Glob', search, base, approve, resources))
      .approvedSearchPath,
    search.path,
  );
  assert.equal(
    (await authorizeFileSearch(store, paths, run, 'Grep', search, base, approve, resources))
      .approvedSearchPath,
    search.path,
  );
  await assert.rejects(
    auth.authorize({ ...run, permissionMode: 'full' }, 'Write', read, base, approve),
    { code: 'file-write-path-denied' },
  );
  await assert.rejects(
    auth.authorize({ ...run, runId: 'foreign-run' }, 'Read', read, base, approve),
    { code: 'read-path-denied' },
  );
  await assert.rejects(
    authorizeFileSearch(
      store,
      paths,
      run,
      'Glob',
      { ...search, path: area },
      base,
      approve,
      resources,
    ),
    { code: 'search-path-denied' },
  );
  enabled = false;
  assert.equal(await resources.readableRoot(input.runId, guide, input.signal), undefined);
  await assert.rejects(auth.authorize(run, 'Read', read, base, approve), {
    code: 'read-path-denied',
  });
  assert.equal(approved.length, 4);
  assert.ok(approved.every((item) => item.automatic && item.accessMode === 'read'));
  enabled = true;
  await writeFile(guide, 'Replacement');
  assert.equal(await resources.readableRoot(input.runId, guide, input.signal), undefined);

  unsettled.add(input.runId);
  await resources.release(input.runId);
  const restarted = createSkillResources(options);
  await restarted.cleanup();
  assert.equal(await readFile(guide, 'utf8'), 'Replacement');
  assert.equal(await restarted.activate(input.runId, directory), false);
  unsettled.delete(input.runId);
  await restarted.cleanup();
  await assert.rejects(readFile(guide), { code: 'ENOENT' });
  assert.equal(restarted.isProtected(directory), true);

  await link(join(source, 'unrelated.conf'), join(source, 'assets', 'linked.conf'));
  assert.equal(await resources.prepare(input), undefined);
});

test('cleanup continues past an individual unavailable run and retries it later', async (t) => {
  const area = await realpath(await mkdtemp(join(tmpdir(), 'limea-skill-cleanup-')));
  t.after(() => rm(area, { recursive: true, force: true }));
  const source = join(area, 'source');
  const workspace = join(area, 'workspace');
  await mkdir(workspace);
  await mkdir(source);
  const body = Buffer.from('skill body');
  await writeFile(join(source, 'SKILL.md'), body);
  const directory = join(area, 'staging');
  const resources = createSkillResources({ directory, hasUnsettledCommands: async () => true });
  const copies = new Map<string, string>();
  for (const runId of ['a', 'b']) {
    const version = await resources.prepare({
      runId,
      skill: { name: 'sample-skill', directory: source, source: 'user' },
      expectedBodyBytes: body,
      signal: new AbortController().signal,
      workspaceRoots: [workspace],
      isCurrent: async () => true,
    });
    assert.ok(version);
    copies.set(runId, version.directory);
    await resources.release(runId);
  }
  let failingRun: string | undefined;
  let fail = true;
  const restarted = createSkillResources({
    directory,
    async hasUnsettledCommands(runId) {
      if (fail && runId === (failingRun ??= runId)) throw new Error('Cannot read command state');
      return false;
    },
  });
  await restarted.cleanup();
  assert.ok(failingRun);
  for (const [id, copyDirectory] of copies) {
    if (id === failingRun) assert.ok((await lstat(copyDirectory)).isDirectory());
    else await assert.rejects(lstat(copyDirectory), { code: 'ENOENT' });
  }
  fail = false;
  await restarted.cleanup();
  await assert.rejects(lstat(copies.get(failingRun)!), { code: 'ENOENT' });
});

test(
  'Linux skill copies preserve only the owner execute bit on scripts',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const area = await realpath(await mkdtemp(join(tmpdir(), 'limea-skill-modes-')));
    t.after(() => rm(area, { recursive: true, force: true }));
    const source = join(area, 'source');
    const workspace = join(area, 'workspace');
    await mkdir(workspace);
    await mkdir(join(source, 'scripts', 'nested'), { recursive: true });
    await mkdir(join(source, 'assets'));
    const body = Buffer.from('skill body');
    await writeFile(join(source, 'SKILL.md'), body);
    const executable = join('scripts', 'nested', 'run.sh');
    const readOnly = join('scripts', 'data.txt');
    const asset = join('assets', 'data.txt');
    for (const [file, mode] of [
      [executable, 0o777],
      [readOnly, 0o644],
      [asset, 0o755],
    ] as const) {
      await writeFile(join(source, file), 'example');
      await chmod(join(source, file), mode);
    }
    const resources = createSkillResources({
      directory: join(area, 'staging'),
      hasUnsettledCommands: async () => false,
    });
    const signal = new AbortController().signal;
    const version = await resources.prepare({
      runId: 'run',
      skill: { name: 'sample-skill', directory: source, source: 'user' },
      expectedBodyBytes: body,
      signal,
      workspaceRoots: [workspace],
      isCurrent: async () => true,
    });
    assert.ok(version);
    assert.equal((await lstat(join(version.directory, executable))).mode & 0o777, 0o700);
    assert.equal((await lstat(join(version.directory, readOnly))).mode & 0o777, 0o600);
    assert.equal((await lstat(join(version.directory, asset))).mode & 0o777, 0o600);
    assert.equal(await resources.activate('run', version.directory, signal), true);
    await chmod(join(version.directory, executable), 0o600);
    assert.equal(await resources.readableRoot('run', version.directory, signal), undefined);
  },
);
