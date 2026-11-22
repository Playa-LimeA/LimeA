import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createImageFiles } from '../../infrastructure/filesystem/image-files.ts';
import type { AttachmentStore } from '../ports/attachment-store.ts';
import {
  createAttachmentService,
  decodeTextAttachment,
  looksLikeImage,
} from './attachment-service.ts';
import { readPickedFile } from '../../main/ipc/attachment-file.ts';

async function setup(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-attachments-'));
  const databasePath = join(directory, 'attachments.sqlite');
  const database = await openDatabase({
    databasePath,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = database.store as unknown as AttachmentStore;
  const images = createImageFiles(join(directory, 'image-snapshots'));
  const service = createAttachmentService({ store, images, createId: randomUUID });
  t.after(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  return { directory, databasePath, service, store, images };
}

const owner = { ownerKey: 'nonce:1:0' };
/** 同步仓储抛 StorageError（code 在 detail 上），服务层抛带 code 的错误。 */
const code = (expected: string) => (error: unknown) => {
  const value = error as { code?: string; detail?: { code?: string } };
  assert.equal(value.detail?.code ?? value.code, expected);
  return true;
};
const png = () =>
  sharp({ create: { width: 8, height: 6, channels: 3, background: '#3a7' } })
    .png()
    .toBuffer()
    .then((buffer) => new Uint8Array(buffer));
const text = (value: string) => new TextEncoder().encode(value);

test('按内容判定图片与 UTF-8 文本，二进制与非法编码被拒', async () => {
  assert.equal(looksLikeImage(await png()), true);
  assert.equal(looksLikeImage(text('# 标题')), false);
  assert.equal(decodeTextAttachment(text('你好')), '你好');
  assert.equal(decodeTextAttachment(new Uint8Array([0x61, 0x00, 0x62])), null);
  assert.equal(decodeTextAttachment(new Uint8Array([0xff, 0xfe, 0xfd])), null);
});

test('暂存图片与文本，只返回展示元数据并可按草稿作用域预览', async (t) => {
  const { service } = await setup(t);
  const { draftId } = await service.createDraft(owner, { sessionId: null });
  const imageId = randomUUID();
  const image = await service.stageBytes(owner, {
    draftId,
    attachmentId: imageId,
    name: 'C:\\Users\\someone\\截图.png',
    bytes: await png(),
  });
  assert.equal(image.kind, 'image');
  assert.equal(image.name, '截图.png', '只保留文件名');
  assert.deepEqual(
    { width: image.image?.width, height: image.image?.height },
    { width: 8, height: 6 },
  );
  assert.equal(JSON.stringify(image).includes('Users'), false, '不泄露源路径');
  const note = await service.stageBytes(owner, {
    draftId,
    attachmentId: randomUUID(),
    name: 'notes.md',
    bytes: text('# 计划\n- 一'),
  });
  assert.equal(note.kind, 'text');
  assert.equal(note.mediaType, 'text/markdown');
  // 同一附件 ID 重复暂存返回已有结果。
  const again = await service.stageBytes(owner, {
    draftId,
    attachmentId: imageId,
    name: 'x.png',
    bytes: await png(),
  });
  assert.equal(again.name, '截图.png');
  assert.equal((await service.listDraft(owner, { draftId })).length, 2);
  const preview = await service.preview(owner, {
    scope: 'draft',
    draftId,
    attachmentId: note.attachmentId,
  });
  assert.deepEqual(preview, {
    kind: 'text',
    mediaType: 'text/markdown',
    text: '# 计划\n- 一',
    name: 'notes.md',
  });
  const imagePreview = await service.preview(owner, {
    scope: 'draft',
    draftId,
    attachmentId: imageId,
  });
  assert.equal(imagePreview.kind, 'image');
});

test('其他页面、旧文档代次与撤销后的所有者不能使用草稿', async (t) => {
  const { service } = await setup(t);
  const { draftId } = await service.createDraft(owner, { sessionId: null });
  const stage = (caller: { ownerKey: string }) =>
    service.stageBytes(caller, {
      draftId,
      attachmentId: randomUUID(),
      name: 'a.txt',
      bytes: text('a'),
    });
  await assert.rejects(stage({ ownerKey: 'nonce:2:0' }), code('attachment-draft-unavailable'));
  await assert.rejects(
    service.preview(
      { ownerKey: 'nonce:1:1' },
      { scope: 'draft', draftId, attachmentId: randomUUID() },
    ),
    code('attachment-draft-unavailable'),
  );
  const staged = await stage(owner);
  await service.revokeOwner(owner.ownerKey);
  await assert.rejects(service.listDraft(owner, { draftId }), code('attachment-draft-unavailable'));
  // 撤销后迟到的同代次请求不能再落库。
  await assert.rejects(
    service.createDraft(owner, { sessionId: null }),
    code('attachment-draft-unavailable'),
  );
  await assert.rejects(stage(owner), code('attachment-draft-unavailable'));
  assert.ok(staged.attachmentId);
});

test('数量、单个文本与文本合计上限在暂存时核对', async (t) => {
  const { service } = await setup(t);
  const { draftId } = await service.createDraft(owner, { sessionId: null });
  await assert.rejects(
    service.stageBytes(owner, {
      draftId,
      attachmentId: randomUUID(),
      name: 'big.log',
      bytes: text('a'.repeat(256 * 1024 + 1)),
    }),
    code('attachment-text-exceeded'),
  );
  for (let index = 0; index < 2; index++)
    await service.stageBytes(owner, {
      draftId,
      attachmentId: randomUUID(),
      name: `part-${index}.log`,
      bytes: text('b'.repeat(256 * 1024)),
    });
  await assert.rejects(
    service.stageBytes(owner, {
      draftId,
      attachmentId: randomUUID(),
      name: 'one-more.log',
      bytes: text('c'),
    }),
    code('attachment-text-exceeded'),
  );
  const { draftId: second } = await service.createDraft(owner, { sessionId: null });
  for (let index = 0; index < 10; index++)
    await service.stageBytes(owner, {
      draftId: second,
      attachmentId: randomUUID(),
      name: `${index}.txt`,
      bytes: text(String(index)),
    });
  await assert.rejects(
    service.stageBytes(owner, {
      draftId: second,
      attachmentId: randomUUID(),
      name: '11.txt',
      bytes: text('x'),
    }),
    code('attachment-count-exceeded'),
  );
  await assert.rejects(
    service.stageBytes(owner, {
      draftId: second,
      attachmentId: randomUUID(),
      name: 'bin.dat',
      bytes: new Uint8Array([1, 0, 2]),
    }),
    code('attachment-count-exceeded'),
  );
});

test('不支持的二进制被拒；取消与丢弃草稿删除暂存行', async (t) => {
  const { service } = await setup(t);
  const { draftId } = await service.createDraft(owner, { sessionId: null });
  await assert.rejects(
    service.stageBytes(owner, {
      draftId,
      attachmentId: randomUUID(),
      name: 'bin.dat',
      bytes: new Uint8Array([1, 0, 2]),
    }),
    code('attachment-type-unsupported'),
  );
  const staged = await service.stageBytes(owner, {
    draftId,
    attachmentId: randomUUID(),
    name: 'a.txt',
    bytes: text('a'),
  });
  await service.cancel(owner, { draftId, attachmentId: staged.attachmentId });
  assert.equal((await service.listDraft(owner, { draftId })).length, 0);
  await service.stageBytes(owner, {
    draftId,
    attachmentId: randomUUID(),
    name: 'b.txt',
    bytes: text('b'),
  });
  await service.discardDraft(owner, { draftId });
  await assert.rejects(service.listDraft(owner, { draftId }), code('attachment-draft-unavailable'));
});

test('后台启动清理全部草稿与撤销记录', async (t) => {
  const { service, databasePath } = await setup(t);
  const { draftId } = await service.createDraft(owner, { sessionId: null });
  await service.stageBytes(owner, {
    draftId,
    attachmentId: randomUUID(),
    name: 'a.txt',
    bytes: text('a'),
  });
  await service.revokeOwner('nonce:9:0');
  await service.initialize();
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    for (const table of ['attachment_drafts', 'attachment_revoked_owners', 'message_attachments'])
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get()!['n'], 0, table);
  } finally {
    db.close();
  }
});

test('数据库约束拒绝非法的附件状态组合', async (t) => {
  const { databasePath, service } = await setup(t);
  const { draftId } = await service.createDraft(owner, { sessionId: null });
  const db = new DatabaseSync(databasePath);
  const insert = (fields: string, values: unknown[]) =>
    db
      .prepare(
        `INSERT INTO message_attachments(attachment_id,kind,name,media_type,bytes,created_at,${fields}) VALUES (?,?,?,?,?,?,${values.map(() => '?').join(',')})`,
      )
      .run(randomUUID(), 'text', 'a.txt', 'text/plain', 1, 0, ...(values as never[]));
  // 文本附件缺正文、bound 缺消息、staged 带顺序、文本附件写省略时间。
  assert.throws(() => insert('state,draft_id', ['staged', draftId]));
  assert.throws(() => insert('state,draft_id,text_content,ordinal', ['staged', draftId, 'a', 0]));
  assert.throws(() =>
    insert('state,draft_id,text_content,omitted_at', ['staged', draftId, 'a', 1]),
  );
  assert.throws(() => insert('state,text_content,ordinal', ['bound', 'a', 0]));
  insert('state,draft_id,text_content', ['staged', draftId, 'a']);
  db.close();
});

test('主进程读取选择的文件：拒绝目录、链接与超限，读取量不超过上限加一', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-picked-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'a.txt');
  await writeFile(file, 'hello');
  assert.deepEqual(Buffer.from(await readPickedFile(file)).toString(), 'hello');
  await assert.rejects(readPickedFile(file, 4), /attachment-size-exceeded/);
  await mkdir(join(directory, 'dir'));
  await assert.rejects(readPickedFile(join(directory, 'dir')), /attachment-not-regular-file/);
  const link = join(directory, 'link.txt');
  try {
    await symlink(file, link);
  } catch {
    return; // Windows 未开启开发者模式时无法创建符号链接
  }
  await assert.rejects(readPickedFile(link), /attachment-not-regular-file/);
});
