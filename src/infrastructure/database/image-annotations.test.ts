import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createRepositories } from './repositories.ts';
import { StorageError } from './errors.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import type { AnnotationDocument } from '../../shared/contracts/image-annotation.ts';

const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));

const document = (patch: Partial<AnnotationDocument> = {}): AnnotationDocument => ({
  version: 1,
  target: { messageId: 'assistant-1', source: 'draft.png' },
  nextIndex: 2,
  image: { width: 800, height: 600 },
  items: [
    {
      id: randomUUID(),
      index: 1,
      createdAt: 1,
      kind: 'rect',
      box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      note: '这个按钮点了没反应',
    },
  ],
  ...patch,
});

async function database() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-annotations-'));
  const db = new DatabaseSync(join(directory, 'annotations.sqlite'));
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    migrations,
    () => {},
    async () => {},
  );
  db.exec('BEGIN');
  db.prepare('INSERT INTO sessions(session_id,title,created_at,updated_at) VALUES(?,?,?,?)').run(
    'session-1',
    '标注',
    1,
    1,
  );
  db.prepare(
    'INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at) VALUES(?,?,?,?,?,?,?,?)',
  ).run('run-1', 'session-1', 'request-1', 'user-1', 'assistant-1', 'running', 1, null);
  for (const [id, sequence, role] of [
    ['user-1', 1, 'user'],
    ['assistant-1', 2, 'assistant'],
  ] as const)
    db.prepare(
      'INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,revision,content,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run(id, 'session-1', 'run-1', sequence, role, 'complete', 0, '', 1, 1);
  db.exec('COMMIT');
  const preview = JSON.stringify({
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    width: 800,
    height: 600,
  });
  const sha = 'a'.repeat(64);
  db.prepare('INSERT INTO message_image_blobs(sha256,image_json) VALUES(?,?)').run(sha, preview);
  const snapshot = (state: string, withPreview = true) => {
    db.prepare('DELETE FROM message_images WHERE message_id=? AND source=?').run(
      'assistant-1',
      'draft.png',
    );
    // 删除快照会触发 0042 的 blob 清理触发器，所以重建顺序是：先删、再补预览、最后插回快照。
    db.prepare('INSERT OR IGNORE INTO message_image_blobs(sha256,image_json) VALUES(?,?)').run(
      sha,
      preview,
    );
    db.prepare(
      'INSERT INTO message_images(message_id,source,metadata_json,sha256) VALUES(?,?,?,?)',
    ).run(
      'assistant-1',
      'draft.png',
      JSON.stringify({ state, source: 'draft.png', capturedAt: 1 }),
      withPreview ? sha : null,
    );
  };
  snapshot('ready');
  const store = createRepositories(db);
  return {
    db,
    store,
    snapshot,
    async close() {
      db.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

const code = (error: unknown) =>
  error instanceof StorageError ? error.detail.code : String(error);

test('标注按消息快照读写，字节数按文档序列化长度写入', async () => {
  const fixture = await database();
  try {
    const value = document();
    await fixture.store.saveImageAnnotation({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
      document: value,
      now: 1700,
    });
    const saved = await fixture.store.getImageAnnotation({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
    });
    assert.deepEqual(saved?.document, value);
    assert.equal(saved?.bytes, Buffer.byteLength(JSON.stringify(value), 'utf8'));
    assert.equal(saved?.updatedAt, 1700);
    // 读取会刷新最近访问时间；清理扫描按这一列排序，不能只依赖写入时间。
    const accessed = Number(
      fixture.db
        .prepare('SELECT last_accessed FROM image_annotations WHERE message_id=? AND source=?')
        .get('assistant-1', 'draft.png')?.['last_accessed'],
    );
    assert.ok(accessed > 1700);
    assert.equal(
      await fixture.store.getImageAnnotation({
        sessionId: 'session-1',
        messageId: 'assistant-1',
        source: 'other.png',
      }),
      null,
    );
  } finally {
    await fixture.close();
  }
});

test('同一快照重复保存覆盖旧文档与字节数', async () => {
  const fixture = await database();
  try {
    await fixture.store.saveImageAnnotation({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
      document: document(),
      now: 1,
    });
    const bigger = document({
      nextIndex: 3,
      items: [
        ...document().items,
        {
          id: randomUUID(),
          index: 2,
          createdAt: 2,
          kind: 'rect',
          box: { x: 0.4, y: 0.4, width: 0.1, height: 0.1 },
        },
      ],
    });
    await fixture.store.saveImageAnnotation({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
      document: bigger,
      now: 2,
    });
    const saved = await fixture.store.getImageAnnotation({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
    });
    assert.equal(saved?.document.items.length, 2);
    assert.equal(saved?.bytes, Buffer.byteLength(JSON.stringify(bigger), 'utf8'));
    assert.equal(saved?.updatedAt, 2);
    assert.equal(
      (
        fixture.db.prepare('SELECT count(*) AS count FROM image_annotations').get() as {
          count: number;
        }
      ).count,
      1,
    );
  } finally {
    await fixture.close();
  }
});

test('快照未就绪、不可用、缺预览时分别拒绝且原因可区分', async () => {
  const fixture = await database();
  try {
    const write = async () =>
      fixture.store.saveImageAnnotation({
        sessionId: 'session-1',
        messageId: 'assistant-1',
        source: 'draft.png',
        document: document(),
        now: 1,
      });
    fixture.snapshot('pending');
    await assert.rejects(write, (error) => code(error) === 'image-annotation-pending');
    fixture.snapshot('unavailable');
    await assert.rejects(write, (error) => code(error) === 'image-annotation-unavailable');
    fixture.snapshot('ready', false);
    await assert.rejects(write, (error) => code(error) === 'image-annotation-preview-missing');
    fixture.db.prepare('DELETE FROM message_images').run();
    await assert.rejects(write, (error) => code(error) === 'image-annotation-not-ready');
    assert.equal(
      (
        fixture.db.prepare('SELECT count(*) AS count FROM image_annotations').get() as {
          count: number;
        }
      ).count,
      0,
      '被拒绝的写入不得留下行',
    );
  } finally {
    await fixture.close();
  }
});

test('会话归属、文档目标与文档内容都在写入前校验', async () => {
  const fixture = await database();
  try {
    const save = async (patch: { sessionId?: string; document?: AnnotationDocument } = {}) =>
      fixture.store.saveImageAnnotation({
        sessionId: patch.sessionId ?? 'session-1',
        messageId: 'assistant-1',
        source: 'draft.png',
        document: patch.document ?? document(),
        now: 1,
      });
    await assert.rejects(
      save({ sessionId: 'session-2' }),
      (error) => code(error) === 'image-reference-missing',
    );
    await assert.rejects(
      save({ document: document({ target: { messageId: 'assistant-1', source: 'other.png' } }) }),
      (error) => code(error) === 'image-annotation-target-mismatch',
    );
    const zero = document();
    zero.items[0]!.box = { x: 0.5, y: 0.5, width: 0, height: 0.1 };
    await assert.rejects(
      save({ document: zero }),
      (error) => code(error) === 'image-annotation-invalid',
    );
    const duplicated = document();
    duplicated.items = [duplicated.items[0]!, { ...duplicated.items[0]!, id: randomUUID() }];
    duplicated.nextIndex = 2;
    await assert.rejects(
      save({ document: duplicated }),
      (error) => code(error) === 'image-annotation-invalid',
    );
    const tooMany = document();
    tooMany.items = Array.from({ length: 65 }, (_, index) => ({
      id: randomUUID(),
      index: index + 1,
      createdAt: 1,
      kind: 'rect' as const,
      box: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
    }));
    tooMany.nextIndex = 66;
    await assert.rejects(
      save({ document: tooMany }),
      (error) => code(error) === 'image-annotation-invalid',
    );
  } finally {
    await fixture.close();
  }
});

test('快照从捕获中重新写入就绪时保留已有标注，且确实发生了写入', async () => {
  const fixture = await database();
  try {
    const value = document();
    await fixture.store.saveImageAnnotation({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
      document: value,
      now: 1,
    });
    assert.ok(
      await fixture.store.getImageAnnotation({
        sessionId: 'session-1',
        messageId: 'assistant-1',
        source: 'draft.png',
      }),
      '重建前标注应存在',
    );
    // 不删父行（删行会级联删标注），只把状态改回捕获中，模拟重新捕获。
    fixture.db
      .prepare('UPDATE message_images SET metadata_json=? WHERE message_id=? AND source=?')
      .run(
        JSON.stringify({ state: 'pending', source: 'draft.png', capturedAt: 1 }),
        'assistant-1',
        'draft.png',
      );
    await fixture.store.saveMessageImage({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
      value: {
        state: 'ready',
        source: 'draft.png',
        capturedAt: 2,
        image: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', width: 800, height: 600 },
      },
    });
    const metadata = JSON.parse(
      String(
        fixture.db
          .prepare('SELECT metadata_json FROM message_images WHERE message_id=? AND source=?')
          .get('assistant-1', 'draft.png')?.['metadata_json'],
      ),
    ) as { state: string; capturedAt: number };
    assert.equal(metadata.state, 'ready');
    assert.equal(metadata.capturedAt, 2, '重新捕获必须真的写回快照');
    const saved = await fixture.store.getImageAnnotation({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
    });
    assert.ok(saved);
    assert.deepEqual(saved.document, value);
  } finally {
    await fixture.close();
  }
});

test('入参、文档字段与读路径损坏都按错误码拒绝', async () => {
  const fixture = await database();
  try {
    const save = async (
      input: Partial<{ sessionId: string; source: string }>,
      value = document(),
    ) =>
      fixture.store.saveImageAnnotation({
        sessionId: input.sessionId ?? 'session-1',
        messageId: 'assistant-1',
        source: input.source ?? 'draft.png',
        document: value,
        now: 1,
      });
    await assert.rejects(
      save({ source: '' }),
      (error) => code(error) === 'image-annotation-invalid',
    );
    const longNote = document();
    longNote.items[0]!.note = 'a'.repeat(201);
    await assert.rejects(save({}, longNote), (error) => code(error) === 'image-annotation-invalid');
    const outOfBounds = document();
    outOfBounds.items[0]!.box = { x: 0.9, y: 0.1, width: 0.2, height: 0.2 };
    await assert.rejects(
      save({}, outOfBounds),
      (error) => code(error) === 'image-annotation-invalid',
    );
    const indexAhead = document();
    indexAhead.nextIndex = 1;
    await assert.rejects(
      save({}, indexAhead),
      (error) => code(error) === 'image-annotation-invalid',
    );
    const badId = document();
    badId.items[0]!.id = 'not-a-uuid';
    await assert.rejects(save({}, badId), (error) => code(error) === 'image-annotation-invalid');
    await assert.rejects(
      async () =>
        fixture.store.getImageAnnotation({
          sessionId: 'session-2',
          messageId: 'assistant-1',
          source: 'draft.png',
        }),
      (error) => code(error) === 'image-reference-missing',
    );
    await fixture.store.saveImageAnnotation({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      source: 'draft.png',
      document: document(),
      now: 1,
    });
    fixture.db
      .prepare("UPDATE image_annotations SET document_json='{}' WHERE message_id=? AND source=?")
      .run('assistant-1', 'draft.png');
    await assert.rejects(
      async () =>
        fixture.store.getImageAnnotation({
          sessionId: 'session-1',
          messageId: 'assistant-1',
          source: 'draft.png',
        }),
      (error) => code(error) === 'image-annotation-corrupt',
    );
  } finally {
    await fixture.close();
  }
});
