import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './open-database.ts';
import { createRepositories } from './repositories.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import {
  BLANK_CHARACTER_ID,
  type WorldbookEntry,
} from '../../shared/contracts/character-library.ts';
import { teamOnboardingInputId } from '../../shared/contracts/team-notice.ts';
import type { StoredCharacterRevision } from '../../application/ports/character-library-store.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');
const entry = (id: string, triggers: string[]): WorldbookEntry => ({
  id,
  name: id,
  triggers,
  permanent: false,
  linkedTriggers: [],
  content: `content-${id}`,
});
const revision = (
  characterId: string,
  number = 1,
  worldbook = [entry('A', ['昔涟']), entry('B', ['星穹'])],
): StoredCharacterRevision => ({
  summary: {
    characterId,
    revision: number,
    name: characterId,
    description: '',
    version: '1',
    avatar: null,
    cover: null,
    builtin: characterId.startsWith('builtin:'),
  },
  runtime: { ...(characterId === BLANK_CHARACTER_ID ? {} : { soul: `soul-${number}` }), worldbook },
  archive: new Uint8Array(),
});
const run = (sessionId: string, index: number, content = '昔涟', characterId?: string) => ({
  sessionId,
  runId: `${sessionId}-${index}`,
  requestKey: `${sessionId}-${index}`,
  inputMessageId: `${sessionId}-u${index}`,
  outputMessageId: `${sessionId}-a${index}`,
  content,
  ...(characterId ? { characterId } : {}),
});
test('character admission, durable deduplication, version pinning, deletion and default blank role', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-character-db-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const path = join(dir, 'limea.sqlite');
  let database = await openDatabase({ databasePath: path, migrationsDirectory });
  const custom = revision('card:test');
  custom.summary.avatar = { kind: 'builtin', id: 'limia' };
  database.store.initializeCharacterLibrary([revision(BLANK_CHARACTER_ID, 1, []), custom]);
  for (const sessionId of ['one', 'two', 'blank'])
    database.store.createSession({ sessionId, title: '新会话' });
  const first = run('one', 1, '昔涟', 'card:test');
  database.store.beginRun(first);
  assert.equal(database.store.getSession('one')?.characterId, 'card:test');
  assert.equal(database.store.getSession('one')?.characterRevision, 1);
  assert.equal(
    database.store.listSessions({}).items.find((s) => s.sessionId === 'one')?.characterRevision,
    1,
  );
  assert.equal('avatar' in database.store.getSession('one')!, false, '会话摘要不重复携带图片内容');
  assert.equal(database.store.getRunCharacter(first.runId).soul, 'soul-1');
  assert.deepEqual(database.store.getConversationCharacter('one').activatedEntryIds, ['A']);
  assert.deepEqual(database.store.beginRun(first), database.store.getRun(first.runId));
  assert.throws(
    () => database.store.beginRun({ ...first, characterId: BLANK_CHARACTER_ID }),
    /角色选择不一致/,
  );
  assert.throws(() => database.store.beginRun(run('one', 2, '星穹')), /已有运行/);
  assert.deepEqual(database.store.getConversationCharacter('one').activatedEntryIds, ['A']);
  database.store.finishRun({ runId: first.runId, revision: 1, status: 'failed', content: '' });
  database.store.beginRun(run('one', 2, '昔涟 昔涟'));
  assert.deepEqual(
    database.store.getRunCharacter('one-2').worldbook.map((e) => e.id),
    ['A'],
  );
  database.store.finishRun({ runId: 'one-2', revision: 1, status: 'cancelled', content: '' });
  assert.throws(
    () => database.store.beginRun(run('one', 3, '你好', BLANK_CHARACTER_ID)),
    /不能中途切换/,
  );
  database.store.beginRun(run('two', 1, '你好', 'card:test'));
  database.store.finishRun({ runId: 'two-1', revision: 1, status: 'completed', content: '' });
  assert.deepEqual(database.store.getConversationCharacter('two').activatedEntryIds, []);
  database.store.beginRun(run('blank', 1, '昔涟'));
  database.store.finishRun({ runId: 'blank-1', revision: 1, status: 'completed', content: '' });
  assert.equal(database.store.getRunCharacter('blank-1').characterId, BLANK_CHARACTER_ID);
  assert.equal(database.store.getRunCharacter('blank-1').soul, undefined);
  database.store.saveCharacterRevision({
    ...revision('card:test', 2, [entry('A', ['昔涟']), entry('B', ['星穹'])]),
    expectedRevision: 1,
  });
  assert.equal(database.store.getConversationCharacter('one').character.revision, 1);
  assert.deepEqual(
    database.store.getCharacterAvatars([
      { characterId: 'card:test', revision: 1 },
      { characterId: 'card:test', revision: 1 },
      { characterId: 'card:test', revision: 2 },
      { characterId: 'missing', revision: 1 },
    ]),
    [
      { characterId: 'card:test', revision: 1, avatar: { kind: 'builtin', id: 'limia' } },
      { characterId: 'card:test', revision: 2, avatar: null },
      { characterId: 'missing', revision: 1, avatar: null },
    ],
  );
  assert.throws(() =>
    database.store.getCharacterAvatars(
      Array.from({ length: 17 }, () => ({ characterId: 'card:test', revision: 1 })),
    ),
  );
  database.close();
  database = await openDatabase({ databasePath: path, migrationsDirectory });
  try {
    assert.deepEqual(database.store.getConversationCharacter('one').activatedEntryIds, ['A']);
    database.store.upgradeConversationCharacter({ sessionId: 'one', expectedRevision: 1 });
    assert.equal(database.store.getSession('one')?.characterRevision, 2);
    assert.equal(database.store.getSession('two')?.characterRevision, 1);
    const archived = database.store.updateSessionSidebar({ sessionId: 'one', archived: true });
    assert.equal(archived.characterRevision, 2);
    assert.equal(
      database.store.listSessions({ archived: true }).items[0]?.characterId,
      'card:test',
    );
    database.store.updateSessionSidebar({ sessionId: 'one', archived: false });
    database.store.beginRun(run('one', 3, '星穹'));
    assert.equal(database.store.getRunCharacter('one-3').soul, 'soul-2');
    assert.deepEqual(
      database.store.getRunCharacter('one-3').worldbook.map((e) => e.id),
      ['A', 'B'],
    );
    assert.throws(() => database.store.deleteCharacter('card:test'), /运行中的会话/);
    database.store.finishRun({ runId: 'one-3', revision: 1, status: 'completed', content: '' });
    database.store.deleteCharacter('card:test');
    assert.equal(database.store.getSession('one')?.characterId, BLANK_CHARACTER_ID);
    assert.deepEqual(
      database.store.getCharacterAvatars([{ characterId: 'card:test', revision: 1 }]),
      [{ characterId: 'card:test', revision: 1, avatar: null }],
    );
    const redacted = database.store.getRunCharacter(first.runId);
    assert.equal(redacted.characterId, 'card:test');
    assert.equal(redacted.soul, undefined);
    assert.deepEqual(redacted.worldbook, []);
    assert.equal(database.store.beginRun(first).runId, first.runId);
    assert.throws(
      () => database.store.beginRun({ ...first, characterId: BLANK_CHARACTER_ID }),
      /角色选择不一致/,
    );
    assert.equal(
      database.store.getConversationCharacter('one').character.characterId,
      BLANK_CHARACTER_ID,
    );
    assert.deepEqual(database.store.getConversationCharacter('one').activatedEntryIds, []);
    assert.equal(database.store.listMessages({ sessionId: 'one', limit: 100 }).items.length, 6);
    assert.throws(() => database.store.deleteCharacter(BLANK_CHARACTER_ID), /不能删除/);
  } finally {
    database.close();
  }
});
test('reinstalling a character restores only its team direct conversation and history', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-team-character-'));
  const database = await openDatabase({
    databasePath: join(dir, 'limea.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    database.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { store } = database;
  const characterId = 'card:member';
  const otherId = 'card:other';
  const memberChat = teamDirectSessionId(characterId);
  const otherChat = teamDirectSessionId(otherId);
  const assistantChat = teamDirectSessionId(BLANK_CHARACTER_ID);
  store.initializeCharacterLibrary([
    revision(BLANK_CHARACTER_ID, 1, []),
    revision(characterId),
    revision(otherId),
  ]);
  for (const [sessionId, roleId] of [
    [memberChat, characterId],
    [otherChat, otherId],
    [assistantChat, BLANK_CHARACTER_ID],
    ['ordinary', characterId],
  ] as const) {
    store.createSession({ sessionId, title: '会话', conversationMode: 'chat' });
    const first = run(sessionId, 1, '昔涟', roleId);
    store.beginRun(first);
    store.finishRun({ runId: first.runId, revision: 1, status: 'completed', content: roleId });
  }
  store.deleteCharacter(characterId);
  assert.equal(
    store.getConversationCharacter(memberChat).character.characterId,
    BLANK_CHARACTER_ID,
  );
  store.saveCharacterRevision({ ...revision(characterId), expectedRevision: 0 });
  assert.deepEqual(store.getConversationCharacter(memberChat).activatedEntryIds, []);
  const next = run(memberChat, 2, '继续', characterId);
  store.beginRun(next);
  assert.equal(store.getRunCharacter(next.runId).characterId, characterId);
  store.finishRun({ runId: next.runId, revision: 1, status: 'completed', content: '记得' });
  assert.deepEqual(
    store
      .listMessages({ sessionId: memberChat, limit: 10 })
      .items.map((message) => store.getMessage(message.messageId)?.content),
    ['昔涟', characterId, '继续', '记得'],
  );
  const summaries = store.listTeamDirectChats();
  assert.deepEqual(
    Object.fromEntries(summaries.map((chat) => [chat.characterId, chat.lastReply])),
    { [characterId]: '记得', [otherId]: otherId, [BLANK_CHARACTER_ID]: BLANK_CHARACTER_ID },
  );
  assert.equal(
    store.getConversationCharacter('ordinary').character.characterId,
    BLANK_CHARACTER_ID,
  );
  store.saveCharacterRevision({ ...revision(characterId, 2), expectedRevision: 1 });
  const pinned = store.listTeamDirectChats().find((chat) => chat.sessionId === memberChat)!;
  assert.equal(pinned.characterRevision, 1);
  assert.equal(pinned.latestCharacterRevision, 2);
  store.upgradeConversationCharacter({ sessionId: memberChat, expectedRevision: 1 });
  const upgraded = store.listTeamDirectChats().find((chat) => chat.sessionId === memberChat)!;
  assert.equal(upgraded.characterRevision, 2);
  assert.equal(upgraded.latestCharacterRevision, 2);
});

test('删除角色时撤销暂停的入驻询问，重装同一身份后不会补发', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    loadMigrations(migrationsDirectory),
    () => {},
    async () => {},
  );
  const store = createRepositories(db);
  const characterId = 'card:member';
  const card = revision(characterId);
  const sessionId = teamDirectSessionId(characterId);
  const inputId = teamOnboardingInputId(characterId);
  store.initializeCharacterLibrary([revision(BLANK_CHARACTER_ID, 1, []), card]);
  store.teamRoster({ op: 'initialize', memberIds: [], assistantMemberId: null });
  store.teamRoster({ op: 'invite', memberIds: [characterId] });
  assert.equal(store.nextSessionInput({ sessionId })?.inputId, inputId);
  store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });

  store.deleteCharacter(characterId);
  assert.equal(
    db.prepare('SELECT state FROM session_inputs WHERE input_id=?').get(inputId)?.state,
    'deleted',
  );
  assert.equal(store.sessionInputAction({ action: 'snapshot', sessionId }).queue.pauseReason, null);

  store.saveCharacterRevision({ ...card, expectedRevision: 0 });
  assert.equal(store.getConversationCharacter(sessionId).character.characterId, characterId);
  store.teamRoster({ op: 'invite', memberIds: [characterId] });
  assert.deepEqual(store.resumeTeamNoticeQueues('model-available'), []);
  assert.equal(store.nextSessionInput({ sessionId }), null);
  assert.equal(
    db.prepare('SELECT input_id FROM team_member_onboarding WHERE character_id=?').get(characterId)
      ?.input_id,
    inputId,
  );
});

test('older development sessions migrate to the blank character before library initialization', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const migrations = loadMigrations(migrationsDirectory);
    await migrateDatabase(
      db,
      migrations.filter((entry) => entry.id < '0027'),
      () => {},
      async () => {},
    );
    db.exec("INSERT INTO sessions(session_id,title,created_at,updated_at) VALUES('old','old',1,1)");
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    store.initializeCharacterLibrary([revision(BLANK_CHARACTER_ID, 1, [])]);
    assert.equal(store.getConversationCharacter('old').character.characterId, BLANK_CHARACTER_ID);
    store.initializeCharacterLibrary([]);
    assert.equal(store.getConversationCharacter('old').character.characterId, BLANK_CHARACTER_ID);
  } finally {
    db.close();
  }
});

test('retiring the builtin persona preserves messages, independent cards and upgrade backup across restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-retire-persona-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const databasePath = join(dir, 'limea.sqlite');
  const db = new DatabaseSync(databasePath);
  const legacyId = 'builtin:limia';
  const custom = revision('card:independent');
  // A user-owned copy may have the same name and prompts as the removed builtin.
  custom.summary.name = '苏小柠';
  custom.archive = new Uint8Array([1, 2, 3]);
  const oldRun = run('old', 1, '昔涟', legacyId);
  let messages;
  try {
    await migrateDatabase(
      db,
      loadMigrations(migrationsDirectory).filter((entry) => entry.id < '0059'),
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    store.initializeCharacterLibrary([
      revision(BLANK_CHARACTER_ID, 1, []),
      revision(legacyId),
      custom,
    ]);
    store.createSession({ sessionId: 'old', title: '旧会话' });
    store.createSession({ sessionId: 'custom', title: '独立角色会话' });
    store.beginRun(oldRun);
    store.finishRun({ runId: oldRun.runId, revision: 1, status: 'completed', content: '历史回复' });
    store.beginRun(run('custom', 1, '昔涟', custom.summary.characterId));
    store.finishRun({
      runId: 'custom-1',
      revision: 1,
      status: 'completed',
      content: '独立角色回复',
    });
    db.prepare('INSERT INTO character_settings VALUES(1,?)').run(
      JSON.stringify({
        revision: 4,
        mode: 'limia',
        soul: '保留自定义内容',
        voiceExamples: '保留自定义台词',
        avatar: { kind: 'builtin', id: 'limia' },
      }),
    );
    messages = store.listMessages({ sessionId: 'old', limit: 100 });
  } finally {
    db.close();
  }
  let database = await openDatabase({ databasePath, migrationsDirectory });
  try {
    const { store } = database;
    assert.deepEqual(
      store.listCharacters().map((card) => card.characterId),
      [BLANK_CHARACTER_ID, custom.summary.characterId],
    );
    assert.equal(store.getCharacterRevision({ characterId: legacyId }), null);
    assert.deepEqual(store.getConversationCharacter('old').activatedEntryIds, []);
    assert.equal(store.getConversationCharacter('old').character.characterId, BLANK_CHARACTER_ID);
    assert.deepEqual(store.listMessages({ sessionId: 'old', limit: 100 }), messages);
    assert.deepEqual(store.getRunCharacter(oldRun.runId), {
      characterId: legacyId,
      revision: 1,
      worldbook: [],
    });
    assert.equal(store.beginRun(oldRun).runId, oldRun.runId, '历史请求仍按原身份去重');
    const retained = store.getCharacterRevision({ characterId: custom.summary.characterId })!;
    assert.deepEqual(retained.summary, custom.summary);
    assert.deepEqual(retained.runtime, custom.runtime);
    assert.deepEqual(Buffer.from(retained.archive), Buffer.from(custom.archive));
    assert.equal(
      store.getConversationCharacter('custom').character.characterId,
      custom.summary.characterId,
    );
    assert.equal(store.getRunCharacter('custom-1').soul, 'soul-1');
    assert.deepEqual(store.getCharacterState(), {
      revision: 5,
      mode: 'none',
      soul: '保留自定义内容',
      voiceExamples: '保留自定义台词',
      avatar: null,
    });
    store.beginRun(run('old', 2));
    assert.deepEqual(store.getRunCharacter('old-2'), {
      characterId: BLANK_CHARACTER_ID,
      revision: 1,
      worldbook: [],
    });
    store.finishRun({ runId: 'old-2', revision: 1, status: 'completed', content: '空白助手回复' });
    const backups = await readdir(join(dir, 'backups'));
    assert.equal(backups.length, 1);
    const backup = new DatabaseSync(join(dir, 'backups', backups[0]!), { readOnly: true });
    try {
      assert.ok(
        backup.prepare('SELECT 1 FROM character_library WHERE character_id=?').get(legacyId),
      );
    } finally {
      backup.close();
    }
    database.close();
    database = await openDatabase({ databasePath, migrationsDirectory });
    assert.equal(database.store.listCharacters().length, 2);
    assert.equal(
      database.store.getConversationCharacter('old').character.characterId,
      BLANK_CHARACTER_ID,
    );
    assert.equal(database.store.getCharacterState()?.revision, 5);
    const check = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(
        check
          .prepare('SELECT count(*) AS n FROM character_revisions WHERE character_id=?')
          .get(legacyId)?.n,
        0,
      );
      assert.equal(check.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
      assert.equal(check.prepare('PRAGMA foreign_key_check').get(), undefined);
    } finally {
      check.close();
    }
  } finally {
    database.close();
  }
});
