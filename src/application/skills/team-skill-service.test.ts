import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ModelMessage } from 'ai';
import { createTeamSkillTool } from '../../harness/tools/builtin/skill.ts';
import type { SkillPreference } from '../ports/skill-store.ts';
import { SkillError } from '../../shared/contracts/skills.ts';
import { parseToolInput, parseToolResult } from '../../shared/contracts/tools/tool.ts';
import {
  teamSkillListResultSchema,
  teamSkillPageSize,
  type TeamSkillBinding,
  type TeamSkillListInput,
} from '../../shared/contracts/team-skills.ts';
import { createSkillService } from './skill-service.ts';
import { createTeamSkillService } from './team-skill-service.ts';
import { projectTeamSkillResults } from './team-skill-history.ts';

const name = 'role-skill';

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-team-skill-service-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const officialDirectory = join(directory, 'official');
  const userDirectory = join(directory, 'user');
  async function writeSkill(root: string, body: string, skillName = name, extraFrontmatter = '') {
    await mkdir(join(root, skillName), { recursive: true });
    await writeFile(
      join(root, skillName, 'SKILL.md'),
      `---\nname: ${skillName}\ndescription: Role instruction\n${extraFrontmatter}---\n${body}`,
    );
  }
  await writeSkill(officialDirectory, 'Official body');
  const preferences = new Map<string, SkillPreference>();
  const skills = createSkillService({
    officialDirectory,
    userDirectory,
    store: {
      async listSkillPreferences() {
        return [...preferences.values()];
      },
      async setSkillEnabled(input) {
        const preference = { ...input, updatedAt: Date.now() };
        preferences.set(input.skillId, preference);
        return preference;
      },
      async removeSkillPreference(skillId) {
        preferences.delete(skillId);
      },
    },
  });
  const runs = new Map<string, { characterId: string; installRequest: string | null }>();
  const bindings = new Map<string, TeamSkillBinding>();
  const team = createTeamSkillService({
    skills,
    store: {
      async getTeamSkillRun(id) {
        return runs.get(id) ?? null;
      },
      async listTeamSkillBindings(id) {
        const binding = bindings.get(id);
        return binding ? [binding] : [];
      },
      async executeTeamSkillInstall({ executionId, ...binding }) {
        const run = runs.get(executionId)!;
        bindings.set(run.characterId, binding);
        return { type: 'team-skill-install', name: binding.name, status: 'installed' };
      },
      async removeTeamSkillBinding({ characterId }) {
        bindings.delete(characterId);
      },
      async getToolExecution() {
        return null;
      },
    },
  });
  function run(runId: string, characterId: string, installRequest: string | null = null) {
    runs.set(runId, { characterId, installRequest });
    return team.snapshot(runId);
  }
  const install = (runId: string) =>
    team.installTool.execute(
      { name },
      {
        runId,
        executionId: runId,
        workspaceRoot: '',
        signal: new AbortController().signal,
      },
    );
  const listCandidates = async (
    runId: string,
    input: TeamSkillListInput = {},
    signal = new AbortController().signal,
  ) =>
    teamSkillListResultSchema.parse(
      await team.listTool.execute(input, { runId, workspaceRoot: '', signal }),
    );
  return {
    skills,
    listCandidates,
    addUserSkill: (skillName: string, extraFrontmatter?: string) =>
      writeSkill(userDirectory, 'User skill body', skillName, extraFrontmatter),
    team,
    run,
    install,
    addOverride: () => writeSkill(userDirectory, 'User body'),
    userDirectory,
  };
}

test('lists matching local installable skills and only the current role’s installed versions', async (t) => {
  const { skills, team, run, install, listCandidates, addUserSkill, addOverride } =
    await fixture(t);
  await addUserSkill('hidden-skill', 'disable-model-invocation: true\n');
  await addUserSkill('disabled-skill');
  await skills.setEnabled({ name: 'disabled-skill', enabled: false });
  const skillNames = Array.from({ length: teamSkillPageSize }, (_, index) => 'page-' + index);
  for (const skillName of skillNames) await addUserSkill(skillName);

  await run('find-a', 'a');
  const first = await listCandidates('find-a', { query: 'ROLE INSTRUCTION' });
  assert.deepEqual(
    first.skills.map((skill) => skill.name),
    skillNames,
  );
  assert.equal(first.nextOffset, teamSkillPageSize);
  assert.ok(first.skills.every((skill) => skill.source === 'user' && !skill.installed));

  const official = { name, description: 'Role instruction', source: 'official', installed: false };
  const second = await listCandidates('find-a', {
    query: 'role instruction',
    offset: teamSkillPageSize,
  });
  assert.deepEqual(second.skills, [official]);
  assert.equal(second.nextOffset, null);
  assert.deepEqual(await team.list({ characterId: 'a' }), []);
  assert.deepEqual((await listCandidates('find-a', { query: 'missing' })).skills, []);
  await assert.rejects(listCandidates('host-run'), /team-skills-unavailable/);
  await assert.rejects(listCandidates('find-a', {}, AbortSignal.abort()), { name: 'AbortError' });

  await run('install-a', 'a', name);
  await install('install-a');
  await run('find-b', 'b');
  assert.deepEqual((await listCandidates('find-a', { query: name })).skills, [
    { ...official, installed: true },
  ]);
  assert.deepEqual((await listCandidates('find-b', { query: name })).skills, [official]);

  await addOverride();
  assert.deepEqual((await listCandidates('find-a', { query: name })).skills, [
    { ...official, source: 'user' },
  ]);
});

test('a role installation takes effect next turn without granting it to other roles or changing Work', async (t) => {
  const { skills, team, run, install } = await fixture(t);
  assert.deepEqual(await run('install-a', 'a', name), []);
  assert.deepEqual(await install('install-a'), {
    type: 'team-skill-install',
    name,
    status: 'installed',
  });
  assert.deepEqual(await team.snapshot('install-a'), []);
  await assert.rejects(team.reader.load({ runId: 'install-a', name }), { code: 'skill-unknown' });

  assert.deepEqual(await team.list({ characterId: 'a' }), [name]);
  assert.deepEqual(await team.list({ characterId: 'b' }), []);
  assert.deepEqual(
    (await run('read-a', 'a')).map((skill) => skill.name),
    [name],
  );
  const loaded = await team.reader.load({ runId: 'read-a', name });
  assert.equal(loaded.content, 'Official body');
  const toolMessage: ModelMessage = {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolName: 'Skill',
        toolCallId: 'first-skill-call',
        output: { type: 'text', value: JSON.stringify({ type: 'skill', ...loaded }) },
      },
    ],
  };
  const project = () =>
    projectTeamSkillResults([toolMessage], (skill) => team.canReplay('read-a', skill));
  assert.deepEqual(await project(), [toolMessage]);
  assert.deepEqual(await run('read-b', 'b'), []);
  await assert.rejects(team.reader.load({ runId: 'read-b', name }), { code: 'skill-unknown' });
  assert.deepEqual(await install('read-b'), {
    type: 'team-skill-install',
    name,
    status: 'not-authorized',
  });
  assert.deepEqual(await team.snapshot('host-run'), []);
  await assert.rejects(team.reader.load({ runId: 'host-run', name }), { code: 'skill-unknown' });
  assert.equal((await skills.snapshot('work'))[0]?.name, name);
  assert.equal((await skills.load({ runId: 'work', name })).content, 'Official body');
  assert.deepEqual(await team.remove({ characterId: 'a', name }), []);
  await assert.rejects(team.reader.load({ runId: 'read-a', name }), { code: 'skill-stale' });
  const projected = JSON.stringify(await project());
  assert.match(projected, /team-skill-receipt/);
  assert.doesNotMatch(projected, /Official body/);
  assert.equal((await skills.load({ runId: 'work', name })).content, 'Official body');
});

test('an unreadable role skill directory leaves private chat available and the library retryable', async (t) => {
  const { skills, team, run, install, listCandidates } = await fixture(t);
  await run('install', 'a', name);
  assert.equal((await install('install')).type, 'team-skill-install');
  const discover = skills.teamCandidates;
  skills.teamCandidates = async () => {
    throw new SkillError('skill-stale', '角色技能目录暂时不可用');
  };
  assert.deepEqual(await run('read-during-failure', 'a'), []);
  await assert.rejects(team.list({ characterId: 'a' }), { code: 'skill-stale' });
  await assert.rejects(listCandidates('install'), { code: 'skill-stale' });
  skills.teamCandidates = discover;
  assert.equal((await listCandidates('install')).skills.length, 1);
  assert.deepEqual(
    (await run('retry', 'a')).map((skill) => skill.name),
    [name],
  );
});

test('same-name overrides, edited resources and global disable require a current usable version', async (t) => {
  const { skills, team, run, install, addOverride, userDirectory } = await fixture(t);
  await run('install-official', 'a', name);
  await install('install-official');
  await run('old', 'a');

  await addOverride();
  assert.deepEqual(await team.list({ characterId: 'a' }), []);
  await assert.rejects(team.reader.load({ runId: 'old', name }), { code: 'skill-stale' });
  const reference = 'guide.md';
  const dir = join(userDirectory, name, 'references');
  await mkdir(dir);
  await writeFile(join(dir, reference), 'Approved reference');
  await run('install-user', 'a', name);
  await install('install-user');
  await run('current', 'a');
  assert.equal((await team.reader.load({ runId: 'current', name })).content, 'User body');
  assert.equal(
    (await team.reader.load({ runId: 'current', name, reference })).content,
    'Approved reference',
  );
  await assert.rejects(team.reader.load({ runId: 'current', name, reference: 'GUIDE.MD' }), {
    code: 'skill-reference-invalid',
  });
  await writeFile(join(dir, reference), 'Changed reference');
  await assert.rejects(team.reader.load({ runId: 'current', name, reference }), {
    code: 'skill-stale',
  });
  assert.deepEqual(await team.list({ characterId: 'a' }), []);
  await run('reinstall-user', 'a', name);
  await install('reinstall-user');
  await run('updated', 'a');
  assert.equal(
    (await team.reader.load({ runId: 'updated', name, reference })).content,
    'Changed reference',
  );
  await skills.setEnabled({ name, enabled: false });
  await assert.rejects(team.reader.load({ runId: 'updated', name }), { code: 'skill-stale' });
  assert.deepEqual(await team.list({ characterId: 'a' }), []);
});

test('a role skill reads only the requested resource directory and returns a bare name', async (t) => {
  const { team, run, install, addOverride, userDirectory } = await fixture(t);
  await addOverride();
  const fileName = 'guide..md';
  const references = join(userDirectory, name, 'references');
  const scripts = join(userDirectory, name, 'scripts');
  await mkdir(references);
  await mkdir(scripts);
  await writeFile(join(references, fileName), 'Reference text');
  await writeFile(join(scripts, fileName), 'Script text');
  await writeFile(join(references, 'only-reference.md'), 'Reference only');

  await run('install', 'a', name);
  assert.equal((await install('install')).type, 'team-skill-install');
  await run('read', 'a');
  const tool = createTeamSkillTool(team.reader);
  for (const [reference, text] of [
    [fileName, 'Reference text'],
    [`references/${fileName}`, 'Reference text'],
    [`scripts/${fileName}`, 'Script text'],
  ] as const) {
    const input = parseToolInput('Skill', { name, reference });
    const loaded = await tool.execute(input, { runId: 'read' });
    assert.deepEqual(parseToolResult('Skill', loaded), loaded);
    assert.equal(loaded.content, text);
    assert.equal(loaded.reference, fileName);
  }
  for (const reference of [
    'scripts/only-reference.md',
    'references/../guide..md',
    'assets/guide..md',
  ])
    await assert.rejects(team.reader.load({ runId: 'read', name, reference }), {
      code: 'skill-reference-invalid',
    });
});
