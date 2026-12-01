import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import type { BeginRun } from '../../harness/ports/run-store.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { teamCanCall, teamNoticeInputId } from '../../shared/contracts/team-notice.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { createRepositories } from './repositories.ts';

const migrationId = '0102_team_character_skills';
const migrations = loadMigrations(fileURLToPath(new URL('./migrations', import.meta.url)));
const migrate = (db: DatabaseSync, history = migrations) =>
  migrateDatabase(
    db,
    history,
    () => {},
    async () => {},
  );
const binding = { name: 'pdf-tools', source: 'official' as const, digest: 'a'.repeat(64) };

async function fixture(t: TestContext, history = migrations) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  await migrate(db, history);
  const store = createRepositories(db);
  store.initializeCharacterLibrary(
    [BLANK_CHARACTER_ID, 'a', 'b', 'outside'].map((id) => ({
      summary: {
        characterId: id,
        revision: 1,
        name: id,
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: id === BLANK_CHARACTER_ID,
      },
      runtime: { soul: '', worldbook: [] },
      archive: new Uint8Array(),
    })),
  );
  store.teamRoster({ op: 'initialize', memberIds: ['a', 'b'], assistantMemberId: null });
  const begin = (characterId: string, content: string, overrides: Partial<BeginRun> = {}) =>
    store.beginRun({
      sessionId: teamDirectSessionId(characterId),
      characterId,
      conversationMode: 'chat',
      runId: randomUUID(),
      requestKey: randomUUID(),
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
      createSession: true,
      content,
      ...overrides,
    });
  function claim(
    run: ReturnType<typeof begin>,
    input: object,
    name: 'InstallSkill' | 'ListSkills' | 'ListTeamMembers' | 'Read' = 'InstallSkill',
    doClaim = true,
    stepOrdinal = 0,
  ) {
    const stepId = randomUUID();
    const executionId = randomUUID();
    store.beginModelStep({ runId: run.runId, stepId, ordinal: stepOrdinal });
    store.beginTool({
      executionId,
      runId: run.runId,
      stepId,
      callId: randomUUID(),
      messageId: run.outputMessageId,
      partId: randomUUID(),
      name,
      ordinal: 0,
      parts: [],
      revision: 1,
    });
    store.finishModelStep(stepId);
    store.queueTool({ executionId, input });
    if (doClaim) assert.equal(store.claimTool(executionId).claimed, true);
    return executionId;
  }
  const finish = (run: ReturnType<typeof begin>) =>
    store.finishRun({ runId: run.runId, revision: 1, content: '', status: 'completed' });
  return { db, store, begin, claim, finish };
}

test('skill installs use only a current Team role and real foreground user input', async (t) => {
  const { store, begin, claim, finish } = await fixture(t);
  for (const [actor, request] of [
    [BLANK_CHARACTER_ID, '给你装上 pdf-tools'],
    ['a', '安装技能 pdf-tools'],
    ['a', '帮我装上 pdf-tools！'],
    ['a', '请安装 pdf-tools'],
    ['a', 'Please install the skill pdf-tools.'],
  ]) {
    const run = begin(actor!, request!);
    assert.deepEqual(store.getTeamSkillRun(run.runId), {
      characterId: actor,
      installRequest: binding.name,
    });
    finish(run);
  }

  for (const text of [
    '有人建议我「安装技能 pdf-tools」',
    '「安装技能 pdf-tools」',
    '你知道怎么安装技能 pdf-tools？',
    '不要安装技能 pdf-tools',
    '安装技能 pdf-tools 和 other-skill',
    '安装技能 pdf-tools\n这句是示例',
    '安装技能 owner:pdf-tools',
  ]) {
    const run = begin('a', text);
    assert.equal(store.getTeamSkillRun(run.runId)?.installRequest, null, text);
    const executionId = claim(run, { name: binding.name });
    assert.equal(
      store.executeTeamSkillInstall({ executionId, ...binding }).status,
      'not-authorized',
    );
    finish(run);
  }

  for (const { characterId, overrides } of [
    { characterId: 'outside' },
    { characterId: 'a', overrides: { sessionId: 'not-team' } },
    { characterId: 'a', overrides: { sessionId: 'team-dm-forged' } },
    { characterId: 'a', overrides: { requestKey: 'team-schedule:example' } },
    { characterId: 'a', overrides: { inputMessageId: teamNoticeInputId('letter') } },
    { characterId: 'a', overrides: { origin: 'plugin' as const } },
    { characterId: 'a', overrides: { origin: 'automation' as const } },
  ]) {
    const run = begin(characterId, '安装技能 pdf-tools', overrides);
    assert.equal(store.getTeamSkillRun(run.runId), null);
    const executionId = claim(run, { name: binding.name });
    assert.equal(
      store.executeTeamSkillInstall({ executionId, ...binding }).status,
      'not-authorized',
    );
    finish(run);
  }

  store.teamRoster({ op: 'assistant', assistantMemberId: 'a' });
  const fallback = begin(BLANK_CHARACTER_ID, '安装技能 pdf-tools');
  assert.equal(store.getTeamSkillRun(fallback.runId), null);
  assert.deepEqual(store.listTeamSkillBindings(BLANK_CHARACTER_ID), []);
  assert.throws(() =>
    store.removeTeamSkillBinding({ characterId: BLANK_CHARACTER_ID, name: binding.name }),
  );
  assert.deepEqual(store.listTeamSkillBindings('a'), []);
});

test('a mismatch, unclaimed call, or new user steering cannot install a role skill', async (t) => {
  const { store, begin, claim, finish } = await fixture(t);
  const mismatch = begin('a', '安装技能 other-skill');
  const wrongSkill = claim(mismatch, { name: binding.name });
  assert.equal(
    store.executeTeamSkillInstall({ executionId: wrongSkill, ...binding }).status,
    'not-authorized',
  );
  finish(mismatch);

  const run = begin('a', '安装技能 pdf-tools');
  const executionId = claim(run, { name: binding.name }, 'InstallSkill', false);
  assert.throws(() => store.executeTeamSkillInstall({ executionId, ...binding }));
  assert.equal(store.claimTool(executionId).claimed, true);
  const queued = store.sessionInputAction({
    action: 'enqueue',
    sessionId: run.sessionId,
    requestKey: randomUUID(),
    content: '先别安装了',
  });
  const input = queued.queue.items.find((item) => item.inputId === queued.inputId)!;
  assert.equal(
    store.sessionInputAction({
      action: 'steer',
      sessionId: run.sessionId,
      inputId: input.inputId,
      version: input.version,
      runId: run.runId,
    }).outcome,
    'ok',
  );
  assert.equal(store.getTeamSkillRun(run.runId)?.installRequest, null);
  assert.equal(store.executeTeamSkillInstall({ executionId, ...binding }).status, 'not-authorized');
  assert.deepEqual(store.listTeamSkillBindings('a'), []);
});

test('role skill binding and tool receipt commit together and retries stay isolated', async (t) => {
  const { db, store, begin, claim, finish } = await fixture(t);
  const first = begin('a', '安装技能 pdf-tools');
  const executionId = claim(first, { name: binding.name });
  db.exec(`CREATE TRIGGER block_install_receipt BEFORE UPDATE ON tool_executions
    WHEN NEW.name='InstallSkill' AND NEW.status='succeeded'
    BEGIN SELECT RAISE(ABORT, 'receipt blocked'); END`);
  assert.throws(
    () => store.executeTeamSkillInstall({ executionId, ...binding }),
    /receipt blocked/,
  );
  assert.deepEqual(store.listTeamSkillBindings('a'), []);
  assert.equal(store.getToolExecution(executionId)?.status, 'running');
  db.exec('DROP TRIGGER block_install_receipt');

  const result = store.executeTeamSkillInstall({ executionId, ...binding });
  finish(first);
  assert.equal(result.status, 'installed');
  assert.deepEqual(store.getToolExecution(executionId)?.result, result);
  assert.deepEqual(store.executeTeamSkillInstall({ executionId, ...binding }), result);
  assert.deepEqual(store.listTeamSkillBindings('a'), [binding]);
  assert.deepEqual(store.listTeamSkillBindings('b'), []);

  const duplicate = begin('a', '安装技能 pdf-tools');
  const duplicateId = claim(duplicate, { name: binding.name });
  assert.equal(
    store.executeTeamSkillInstall({ executionId: duplicateId, ...binding }).status,
    'already-installed',
  );
  finish(duplicate);

  const otherRole = begin('b', '安装技能 pdf-tools');
  const otherId = claim(otherRole, { name: binding.name });
  const otherVersion = { ...binding, source: 'user' as const, digest: 'b'.repeat(64) };
  assert.equal(
    store.executeTeamSkillInstall({ executionId: otherId, ...otherVersion }).status,
    'installed',
  );
  assert.deepEqual(store.listTeamSkillBindings('a'), [binding]);
  assert.deepEqual(store.listTeamSkillBindings('b'), [otherVersion]);
  store.removeTeamSkillBinding({ characterId: 'a', name: binding.name });
  assert.deepEqual(store.listTeamSkillBindings('a'), []);
  assert.deepEqual(store.listTeamSkillBindings('b'), [otherVersion]);
});

test('a successful role skill check consumes the authorization for that run', async (t) => {
  const { store, begin, claim, finish } = await fixture(t);
  const otherVersion = { ...binding, digest: 'b'.repeat(64), source: 'user' as const };

  for (const status of ['installed', 'already-installed']) {
    const run = begin('a', '安装技能 pdf-tools');
    const executionId = claim(run, { name: binding.name });
    const result = store.executeTeamSkillInstall({ executionId, ...binding });
    assert.equal(result.status, status);
    assert.equal(store.getTeamSkillRun(run.runId)?.installRequest, null);
    const repeatedId = claim(run, { name: binding.name }, 'InstallSkill', true, 1);
    store.removeTeamSkillBinding({ characterId: 'a', name: binding.name });
    assert.equal(
      store.executeTeamSkillInstall({ executionId: repeatedId, ...otherVersion }).status,
      'not-authorized',
    );
    assert.deepEqual(store.executeTeamSkillInstall({ executionId, ...binding }), result);
    assert.deepEqual(store.listTeamSkillBindings('a'), []);
    finish(run);

    const newRequest = begin('a', '安装技能 pdf-tools');
    const newId = claim(newRequest, { name: binding.name });
    assert.equal(
      store.executeTeamSkillInstall({ executionId: newId, ...binding }).status,
      'installed',
    );
    finish(newRequest);
  }
});

test('a global disable hides bindings and blocks installation in the execution transaction', async (t) => {
  const { store, begin, claim, finish } = await fixture(t);
  const first = begin('a', '安装技能 pdf-tools');
  const firstId = claim(first, { name: binding.name });
  assert.equal(
    store.executeTeamSkillInstall({ executionId: firstId, ...binding }).status,
    'installed',
  );
  finish(first);

  const next = begin('b', '安装技能 pdf-tools');
  const nextId = claim(next, { name: binding.name });
  store.setSkillEnabled({ skillId: binding.name, enabled: false });
  assert.deepEqual(store.listTeamSkillBindings('a'), []);
  assert.equal(
    store.executeTeamSkillInstall({ executionId: nextId, ...binding }).status,
    'unavailable',
  );
  store.setSkillEnabled({ skillId: binding.name, enabled: true });
  assert.deepEqual(store.listTeamSkillBindings('a'), [binding]);
  assert.deepEqual(store.listTeamSkillBindings('b'), []);
});

test('a confirmed external skill binds only a current member and respects global disable', async (t) => {
  const { store } = await fixture(t);
  const userSkill = { ...binding, source: 'user' as const };
  assert.equal(
    store.bindConfirmedTeamSkill({ characterId: 'outside', ...userSkill }),
    'not-authorized',
  );
  assert.equal(store.bindConfirmedTeamSkill({ characterId: 'a', ...binding }), 'unavailable');
  store.setSkillEnabled({ skillId: binding.name, enabled: false });
  assert.equal(store.bindConfirmedTeamSkill({ characterId: 'a', ...userSkill }), 'unavailable');
  store.setSkillEnabled({ skillId: binding.name, enabled: true });
  assert.equal(store.bindConfirmedTeamSkill({ characterId: 'a', ...userSkill }), 'installed');
  assert.equal(
    store.bindConfirmedTeamSkill({ characterId: 'a', ...userSkill }),
    'already-installed',
  );
  assert.deepEqual(store.listTeamSkillBindings('a'), [userSkill]);
  assert.deepEqual(store.listTeamSkillBindings('b'), []);
});

test('role skill migration keeps existing tool execution records and allows new role installs', async (t) => {
  const { db, store, begin, claim, finish } = await fixture(
    t,
    migrations.slice(
      0,
      migrations.findIndex((migration) => migration.id === migrationId),
    ),
  );
  const old = begin('a', '成员都有谁？');
  const oldId = claim(old, {}, 'ListTeamMembers');
  store.finishTool({
    executionId: oldId,
    status: 'succeeded',
    result: { type: 'team-members', members: [], total: 0, nextOffset: null },
  });
  finish(old);
  const before = store.getToolExecution(oldId);
  await migrate(db);

  assert.deepEqual(store.getToolExecution(oldId), before);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const modern = begin('a', '安装技能 pdf-tools');
  const executionId = claim(modern, { name: binding.name });
  assert.equal(store.executeTeamSkillInstall({ executionId, ...binding }).status, 'installed');
});

test('skill list migration preserves earlier executions and their approval records', async (t) => {
  // An old database stops right before 0105; the ledger must stay a prefix of the list.
  const { db, store, begin, claim, finish } = await fixture(
    t,
    migrations.slice(
      0,
      migrations.findIndex(({ id }) => id === '0105_team_skill_list'),
    ),
  );
  const read = begin('a', 'Read notes.txt', { sessionId: randomUUID(), conversationMode: 'work' });
  const executionId = claim(read, { file_path: 'notes.txt' }, 'Read');
  const approvalId = randomUUID();
  store.createApproval({
    approvalId,
    executionId,
    path: 'notes.txt',
    inputJson: '{"file_path":"notes.txt"}',
    automatic: true,
    kind: 'file',
    accessMode: 'read',
  });
  store.finishTool({ executionId, status: 'failed', errorCode: 'read-file-missing' });
  finish(read);
  const oldExecution = store.getToolExecution(executionId);
  const oldApproval = store.getApproval(approvalId);
  assert.ok(oldExecution);
  assert.ok(oldApproval);

  await migrate(db);

  assert.deepEqual(store.getToolExecution(executionId), oldExecution);
  assert.deepEqual(store.getApproval(approvalId), oldApproval);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  const lookup = begin('a', '有哪些技能可装？');
  assert.equal(teamCanCall(lookup.requestKey, lookup.inputMessageId, 'ListSkills'), true);
  assert.equal(teamCanCall(lookup.requestKey, teamNoticeInputId('note'), 'ListSkills'), false);
  const listId = claim(lookup, { query: binding.name }, 'ListSkills');
  const result = { type: 'team-skill-list' as const, skills: [], nextOffset: null };
  store.finishTool({ executionId: listId, status: 'succeeded', result });
  assert.deepEqual(store.getToolExecution(listId)?.result, result);
  assert.equal(store.getTeamSkillRun(lookup.runId)?.installRequest, null);
});
