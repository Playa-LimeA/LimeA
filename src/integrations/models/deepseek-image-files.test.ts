import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabaseClient } from '../../infrastructure/database/client.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createDeepSeekImageFiles } from './deepseek-image-files.ts';
import type { ImageUploadStore } from '../../application/ports/image-upload-store.ts';
import type { RequestImage } from '../../harness/ports/image-request.ts';
import type { FilePart } from 'ai';

const signal = () => new AbortController().signal;
const connection = { baseURL: 'https://images.test/anthropic/v1', apiKey: 'fake-image-key' };
const image: RequestImage = {
  variantId: 'sha256:' + 'a'.repeat(64),
  data: new Uint8Array([1, 2, 3]),
  mediaType: 'image/png',
  bytes: 3,
  width: 1,
  height: 1,
};
const remoteId = (value: FilePart['data'] | undefined) =>
  value && typeof value === 'object' && 'type' in value && value.type === 'reference'
    ? value.reference['anthropic']
    : undefined;
function uploaded(init: RequestInit | undefined, fileId: string, createdAt = Date.now()) {
  assert.equal(init?.redirect, 'error');
  assert.ok(init.body instanceof FormData);
  assert.equal(init.body.get('expires_after[seconds]'), String(7 * 24 * 60 * 60));
  const file = init.body.get('file');
  assert.ok(file instanceof File);
  return Response.json({
    type: 'file',
    id: fileId,
    filename: file.name,
    mime_type: file.type,
    size_bytes: file.size,
    created_at: new Date(createdAt).toISOString(),
  });
}
type Opened = Awaited<ReturnType<typeof openDatabase>>;
function asyncUploads(db: Opened): ImageUploadStore {
  return Object.fromEntries(
    Object.entries(db.store).map(([name, action]) => [
      name,
      async (...args: unknown[]) => Reflect.apply(action, db.store, args),
    ]),
  ) as unknown as ImageUploadStore;
}
async function temporary(
  action: (context: { store: ImageUploadStore; db: Opened; path: string }) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-image-files-'));
  const path = join(directory, 'test.sqlite');
  const db = await openDatabase({
    databasePath: path,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  try {
    await action({ db, path, store: asyncUploads(db) });
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
}
function rows(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT upload_id,status,scope,file_id FROM image_uploads').all();
  } finally {
    db.close();
  }
}

test('上传复用 SDK，先落意图；相同凭据缓存跨重启复用，其他凭据重新上传', async () =>
  temporary(async ({ store, db, path }) => {
    let uploads = 0;
    const keys: (string | null)[] = [];
    const network: typeof fetch = async (_url, init) => {
      assert.ok(rows(path).some((row) => row['status'] === 'uploading'));
      keys.push(new Headers(init?.headers).get('x-api-key'));
      return uploaded(init, `file_${++uploads}`);
    };
    const mutable = { ...connection };
    const first = createDeepSeekImageFiles(store).connect(mutable, network);
    mutable.apiKey = 'mutated-after-connect';
    mutable.baseURL = 'https://different.test';
    assert.equal(
      remoteId((await first.route.resolveFiles!([image], signal())).get(image.variantId)),
      'file_1',
    );
    assert.equal(
      remoteId((await first.route.resolveFiles!([image], signal())).get(image.variantId)),
      'file_1',
    );
    assert.equal(uploads, 1);
    assert.equal(keys[0], connection.apiKey);
    assert.ok(!JSON.stringify(rows(path)).includes(connection.apiKey));
    db.close();
    const reopened = createDatabaseClient({
      workerPath: resolve('src/infrastructure/database/worker.ts'),
      databasePath: path,
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    await reopened.ready;
    try {
      const factory = createDeepSeekImageFiles(reopened.store);
      const restored = factory.connect(connection, network);
      assert.equal(
        remoteId((await restored.route.resolveFiles!([image], signal())).get(image.variantId)),
        'file_1',
      );
      const other = factory.connect({ ...connection, apiKey: 'different-image-key' }, network);
      assert.equal(
        remoteId((await other.route.resolveFiles!([image], signal())).get(image.variantId)),
        'file_2',
      );
      assert.equal(uploads, 2);
      assert.deepEqual(keys, [connection.apiKey, 'different-image-key']);
    } finally {
      await reopened.close();
    }
  }));

test('并发解析同一图片只上传一次，取消一个等待方不取消另一个', async () =>
  temporary(async ({ store }) => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let uploads = 0;
    let nativeSignal: AbortSignal | null | undefined;
    const network: typeof fetch = async (_url, init) => {
      uploads++;
      nativeSignal = init?.signal;
      started.resolve();
      await finish.promise;
      assert.equal(nativeSignal?.aborted, false);
      return uploaded(init, 'file_shared');
    };
    const factory = createDeepSeekImageFiles(store);
    const first = factory.connect(connection, network);
    const second = factory.connect(connection, network);
    const abort = new AbortController();
    const one = first.route.resolveFiles!([image], abort.signal);
    const two = second.route.resolveFiles!([image], signal());
    await started.promise;
    abort.abort();
    await assert.rejects(one);
    finish.resolve();
    assert.equal(remoteId((await two).get(image.variantId)), 'file_shared');
    assert.equal(uploads, 1);
  }));

test('明确过期文件错误只修复一次；其他400不重发模型请求', async () =>
  temporary(async ({ store }) => {
    let uploads = 0;
    let messages = 0;
    let body = '';
    const network: typeof fetch = async (url, init) => {
      if (String(url).endsWith('/files')) return uploaded(init, `file_${++uploads}`);
      messages++;
      body = String(init?.body);
      return messages === 1
        ? Response.json(
            {
              type: 'error',
              error: { type: 'invalid_request_error', message: 'file_1 not found or expired' },
            },
            { status: 400 },
          )
        : Response.json({ ok: true });
    };
    const connected = createDeepSeekImageFiles(store).connect(connection, network);
    await connected.route.resolveFiles!([image], signal());
    const request = {
      method: 'POST',
      body: JSON.stringify({
        messages: [
          {
            role: 'user',
            content: [{ type: 'image', source: { type: 'file', file_id: 'file_1' } }],
          },
        ],
      }),
      signal: signal(),
    };
    const beforeSends: number[] = [];
    const response = await connected.fetch(`${connection.baseURL}/messages`, request, async () => {
      beforeSends.push(messages);
    });
    assert.equal(response.status, 200);
    assert.equal(messages, 2);
    assert.equal(uploads, 2);
    assert.deepEqual(beforeSends, [0, 1]);
    assert.ok(body.includes('file_2'));
    assert.ok(!body.includes('file_1'));
    await response.body?.cancel();

    let attempts = 0;
    const alwaysStale = createDeepSeekImageFiles(store).connect(connection, async (url, init) => {
      if (String(url).endsWith('/files')) return uploaded(init, `file_${++uploads}`);
      attempts++;
      return Response.json({ error: { message: 'file not found' } }, { status: 400 });
    });
    const files = await alwaysStale.route.resolveFiles!([image], signal());
    const final = await alwaysStale.fetch(`${connection.baseURL}/messages`, {
      ...request,
      body: request.body.replaceAll('file_1', String(remoteId(files.get(image.variantId)))),
    });
    assert.equal(final.status, 400);
    assert.equal(attempts, 2);
    await final.body?.cancel();
    let ordinary = 0;
    const badParameter = createDeepSeekImageFiles(store).connect(connection, async (url, init) => {
      if (String(url).endsWith('/files')) return uploaded(init, `file_${++uploads}`);
      ordinary++;
      return Response.json({ error: { message: 'invalid max_tokens' } }, { status: 400 });
    });
    await badParameter.route.resolveFiles!([image], signal());
    await (await badParameter.fetch(`${connection.baseURL}/messages`, request)).body?.cancel();
    assert.equal(ordinary, 1);
  }));

test('上传缓存临近到期时刷新；遗留上传重启标记未知且不自动补传', async () =>
  temporary(async ({ store, path }) => {
    let uploads = 0;
    const factory = createDeepSeekImageFiles(store);
    const connected = factory.connect(connection, async (_url, init) =>
      uploaded(
        init,
        `file_${++uploads}`,
        uploads === 1 ? Date.now() - (7 * 24 * 60 * 60_000 - 30 * 60_000) : Date.now(),
      ),
    );
    await connected.route.resolveFiles!([image], signal());
    await connected.route.resolveFiles!([image], signal());
    assert.equal(uploads, 2);
    const uploadId = randomUUID();
    await store.beginImageUpload({ uploadId, scope: 'f'.repeat(64), variantId: image.variantId });
    await store.recoverImageUploads();
    assert.equal(rows(path).find((row) => row['upload_id'] === uploadId)?.['status'], 'unknown');
    assert.equal(uploads, 2);
  }));

test('配额清理只删除当前凭据下本应用的已知文件，然后重试一次上传', async () =>
  temporary(async ({ store }) => {
    const deleted: string[] = [];
    let sequence = 0;
    let quota = false;
    const network: typeof fetch = async (url, init) => {
      if (init?.method === 'DELETE') {
        deleted.push(String(url));
        return Response.json({ type: 'file_deleted' });
      }
      if (quota) {
        quota = false;
        return Response.json(
          {
            type: 'error',
            error: { type: 'rate_limit_error', message: 'file storage quota exceeded' },
          },
          { status: 429 },
        );
      }
      return uploaded(init, `file_${++sequence}`);
    };
    const factory = createDeepSeekImageFiles(store);
    const first = factory.connect(connection, network);
    const second = factory.connect({ ...connection, apiKey: 'another-key' }, network);
    await first.route.resolveFiles!([image], signal());
    await second.route.resolveFiles!([image], signal());
    quota = true;
    await first.route.resolveFiles!(
      [{ ...image, variantId: 'sha256:' + 'b'.repeat(64) }],
      signal(),
    );
    assert.deepEqual(deleted, [`${connection.baseURL}/files/file_1`]);
    assert.equal(sequence, 3);
  }));
