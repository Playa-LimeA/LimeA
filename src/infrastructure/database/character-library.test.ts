import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './open-database.ts';
import { createRepositories } from './repositories.ts';
import {
  BLANK_CHARACTER_ID,
  LIMIA_CHARACTER_ID,
  type WorldbookEntry,
} from '../../shared/contracts/character-library.ts';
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
  database.store.initializeCharacterLibrary([
    revision(BLANK_CHARACTER_ID, 1, []),
    revision(LIMIA_CHARACTER_ID),
    custom,
  ]);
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
    () => database.store.beginRun({ ...first, characterId: LIMIA_CHARACTER_ID }),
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
    () => database.store.beginRun(run('one', 3, '你好', LIMIA_CHARACTER_ID)),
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
test('0027 assigns existing development sessions to Limia once', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const file of JSON.parse(
      await readFile(join(migrationsDirectory, 'manifest.json'), 'utf8'),
    ) as { file: string }[]) {
      if (file.file.startsWith('0027')) {
        db.exec(
          "INSERT INTO sessions(session_id,title,created_at,updated_at) VALUES('old','old',1,1)",
        );
      }
      db.exec(await readFile(join(migrationsDirectory, file.file), 'utf8'));
    }
    const store = createRepositories(db);
    store.initializeCharacterLibrary([
      revision(BLANK_CHARACTER_ID, 1, []),
      revision(LIMIA_CHARACTER_ID),
    ]);
    assert.equal(store.getConversationCharacter('old').character.characterId, LIMIA_CHARACTER_ID);
    store.initializeCharacterLibrary([]);
    assert.equal(store.getConversationCharacter('old').character.characterId, LIMIA_CHARACTER_ID);
  } finally {
    db.close();
  }
});
