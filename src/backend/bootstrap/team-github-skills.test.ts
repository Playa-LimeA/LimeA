import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ZipFile } from 'yazl';
import { createSkillService } from '../../application/skills/skill-service.ts';
import { readTeamSkillVersion } from '../../application/skills/team-skill-version.ts';
import { githubSkillDraftUrl, type TeamSkillBinding } from '../../shared/contracts/team-skills.ts';
import { createTeamGithubSkills } from './team-github-skills.ts';

const commit = 'a'.repeat(40);
const name = 'example-skill';
const url = 'https://github.com/owner/repo/tree/main/skills/example';
const manifest =
  '---\nname: example-skill\ndescription: Example skill\n---\nApproved instructions.';

async function archive(files: Record<string, string> = {}) {
  const zip = new ZipFile();
  for (const [path, content] of Object.entries({
    'skills/example/SKILL.md': manifest,
    'skills/example/references/hello.md': 'hello',
    'skills/example/scripts/example.js': 'throw new Error("should never execute");',
    'skills/example/assets/figure.txt': 'figure',
    'README.md': 'repo root',
    ...files,
  })) {
    zip.addBuffer(Buffer.from(content), 'owner-repo-aaaa/' + path);
  }
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  return Uint8Array.from(Buffer.concat(chunks));
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'limea-github-skills-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const officialDirectory = join(root, 'official');
  const userDirectory = join(root, 'user');
  const intents = join(root, 'team-skill-install-intents');
  const skills = createSkillService({
    officialDirectory,
    userDirectory,
    store: {
      async listSkillPreferences() {
        return [];
      },
      async setSkillEnabled(input) {
        return { ...input, updatedAt: Date.now() };
      },
      async removeSkillPreference() {},
    },
  });
  await skills.initialize();
  let zip = await archive();
  let sha = commit;
  let failBinding = false;
  const members = new Set(['first', 'second']);
  const bindings = new Map<string, TeamSkillBinding>();
  const events: string[] = [];
  const requests: string[] = [];
  const installer = createTeamGithubSkills({
    skills,
    dataDirectory: root,
    changed: (id) => events.push(id),
    fetch: async (address, init) => {
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.redirect, 'error');
      assert.ok(init?.signal);
      const addressString = String(address);
      requests.push(addressString);
      if (addressString === 'https://api.github.com/repos/owner/repo/commits/main')
        return Response.json({ sha });
      assert.equal(addressString, 'https://codeload.github.com/owner/repo/zip/' + sha);
      return new Response(zip);
    },
    store: {
      async isTeamSkillMember(id) {
        return members.has(id);
      },
      async bindConfirmedTeamSkill({ characterId, ...binding }) {
        if (failBinding) throw new Error('database write failed');
        if (!members.has(characterId)) return 'not-authorized';
        if (bindings.get(characterId)?.digest === binding.digest) return 'already-installed';
        bindings.set(characterId, binding);
        return 'installed';
      },
    },
  });
  async function preview(characterId = 'first', windowId = 1) {
    const result = await installer.preview({ characterId, url }, windowId);
    assert.equal(result.status, 'ready');
    return result;
  }
  return {
    bindings,
    events,
    intents,
    members,
    officialDirectory,
    installer,
    preview,
    requests,
    skills,
    userDirectory,
    setFailBinding(value: boolean) {
      failBinding = value;
    },
    async setArchive(files: Record<string, string>) {
      zip = await archive(files);
    },
    setCommit(value: string) {
      sha = value;
    },
  };
}

test('recognizes only standalone GitHub skill links and install commands', () => {
  assert.equal(githubSkillDraftUrl(url), url);
  assert.equal(githubSkillDraftUrl('<' + url + '>'), url);
  assert.equal(githubSkillDraftUrl('安装技能 <' + url + '>'), url);
  assert.equal(githubSkillDraftUrl('install skill ' + url), url);
  assert.equal(
    githubSkillDraftUrl('https://github.com/owner/repo/blob/main/SKILL.md'),
    'https://github.com/owner/repo/blob/main/SKILL.md',
  );
  for (const input of [
    'read this ' + url,
    'read this <' + url + '>',
    '安装技能 <' + url,
    '安装技能 ' + url + '>',
    '安装技能 <<' + url + '>>',
    '<https://other.example/owner/repo>',
    url + '?param=1',
    url + '/%2e%2e/example',
    url + '/..',
    url + '/%2e%2e%2Fsecret',
    url + '/%0d',
    'https://github.com/owner/repo/pull/12',
    'https://github.com@other.example/owner/repo',
    'https://github.com.evil/owner/repo',
  ])
    assert.equal(githubSkillDraftUrl(input), null, input);
});

test('confirmation is window-bound, single use, and binds pinned content to one member', async (t) => {
  const {
    installer,
    bindings,
    requests,
    userDirectory,
    preview,
    events,
    skills,
    intents,
    setCommit,
  } = await fixture(t);
  const abandoned = await preview();
  assert.equal(abandoned.commit, commit);
  assert.deepEqual(await readdir(userDirectory), []);
  await assert.rejects(readdir(intents), { code: 'ENOENT' });
  assert.equal(bindings.size, 0);
  const first = await preview();
  await assert.rejects(installer.confirm(abandoned, 1));
  assert.equal(await installer.confirm({ approvalId: abandoned.approvalId }, 1), 'expired');
  assert.equal(await installer.confirm({ approvalId: first.approvalId }, 2), 'expired');
  setCommit('b'.repeat(40));
  assert.equal(await installer.confirm({ approvalId: first.approvalId }, 1), 'installed');
  assert.equal(requests.length, 4, 'confirm never fetches a newer version');
  assert.equal(requests[1], 'https://codeload.github.com/owner/repo/zip/' + commit);
  assert.equal(await installer.confirm({ approvalId: first.approvalId }, 1), 'expired');
  assert.deepEqual([...bindings.keys()], ['first']);
  assert.deepEqual(await readdir(intents), []);
  assert.deepEqual(events, ['first']);
  assert.deepEqual(await readdir(userDirectory), [name]);
  const local = await skills.findLocalSkill(name);
  assert.ok(local);
  const version = await readTeamSkillVersion({ ...local, enabled: true }, 'hello.md');
  assert.deepEqual(version?.binding, bindings.get('first'));
  assert.equal(version?.reference, 'hello');
  assert.equal(await readFile(join(local.directory, 'SKILL.md'), 'utf8'), manifest);
  assert.deepEqual(await installer.preview({ characterId: 'second', url }, 1), {
    status: 'conflict',
  });

  setCommit(commit);
  const second = await preview('second');
  assert.equal(await installer.confirm({ approvalId: second.approvalId }, 1), 'installed');
  assert.deepEqual(bindings.get('second'), bindings.get('first'));
  const repeated = await preview('second');
  assert.equal(
    await installer.confirm({ approvalId: repeated.approvalId }, 1),
    'already-installed',
  );
});

test('preserves the import intent across a binding failure and allows an explicit retry', async (t) => {
  const { preview, installer, intents, bindings, userDirectory, setFailBinding } = await fixture(t);
  const first = await preview();
  setFailBinding(true);
  assert.equal(await installer.confirm({ approvalId: first.approvalId }, 1), 'imported');
  assert.equal((await readdir(intents)).length, 1);
  assert.deepEqual(await readdir(userDirectory), [name]);
  assert.equal(bindings.size, 0);
  setFailBinding(false);
  const retry = await preview();
  assert.equal(await installer.confirm({ approvalId: retry.approvalId }, 1), 'installed');
  assert.deepEqual(await readdir(intents), []);
});

test('rejects missing members, changed local files, and official name conflicts', async (t) => {
  const { preview, installer, members, userDirectory, officialDirectory } = await fixture(t);
  const first = await preview();
  members.delete('first');
  assert.equal(await installer.confirm({ approvalId: first.approvalId }, 1), 'unavailable');
  assert.deepEqual(await readdir(userDirectory), []);
  const second = await preview('second');
  await mkdir(join(officialDirectory, name), { recursive: true });
  await writeFile(join(officialDirectory, name, 'SKILL.md'), manifest);
  assert.equal(await installer.confirm({ approvalId: second.approvalId }, 1), 'conflict');
  await rm(join(officialDirectory, name, 'SKILL.md'));
  const retry = await preview('second');
  assert.equal(await installer.confirm({ approvalId: retry.approvalId }, 1), 'installed');
  await writeFile(join(userDirectory, name, 'references', 'hello.md'), 'different');
  assert.deepEqual(await installer.preview({ characterId: 'second', url }, 1), {
    status: 'conflict',
  });
});

test('rejects case-folded path collisions and forged provenance in the archive', async (t) => {
  const { installer, setArchive } = await fixture(t);
  for (const path of [
    'skills/example/Scripts/another.js',
    'skills/example/.limea-github-skill.json',
  ]) {
    await setArchive({ [path]: '{}' });
    assert.deepEqual(await installer.preview({ characterId: 'first', url }, 1), {
      status: 'unavailable',
    });
  }
});
