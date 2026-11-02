import { Worker } from 'node:worker_threads';
import type { PluginDatabase, PluginDatabaseStatement, PluginStorage } from '@limea/plugin-api';
import {
  databaseOptionsSchema,
  PluginDatabaseError,
  pluginStorageId,
  type DatabaseRegistration,
  type PluginDatabaseRequest,
  type PluginDatabaseResponse,
} from './database-protocol.ts';

function connect(
  directory: string,
  pluginId: string,
  options: DatabaseRegistration,
  workerPath?: string,
) {
  const sourceExtension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  const worker = new Worker(
    workerPath ?? new URL(`./database-worker${sourceExtension}`, import.meta.url),
    {
      workerData: { directory, pluginId, options },
    },
  );
  const ready = Promise.withResolvers<void>();
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let sequence = 0;
  let closed = false;
  let closing: Promise<void> | undefined;
  const fail = (error: Error) => {
    closed = true;
    ready.reject(error);
    for (const item of pending.values()) item.reject(error);
    pending.clear();
  };
  worker.on('message', (message: PluginDatabaseResponse) => {
    if (message.type === 'ready') {
      ready.resolve();
      return;
    }
    if (message.type === 'error' && message.id === undefined) {
      fail(new PluginDatabaseError(message.code, message.message));
      return;
    }
    if (message.id === undefined) return;
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    if (message.type === 'error')
      item.reject(new PluginDatabaseError(message.code, message.message));
    else item.resolve(message.value);
  });
  worker.on('error', (cause) =>
    fail(
      new PluginDatabaseError(
        'plugin-database-interrupted',
        '插件数据库线程中断，请重新读取已保存状态核对结果',
        { cause },
      ),
    ),
  );
  worker.on('exit', () => fail(new PluginDatabaseError('plugin-database-interrupted')));
  const request = async <T>(
    type: PluginDatabaseRequest['type'],
    statements: readonly PluginDatabaseStatement[],
  ): Promise<T> => {
    await ready.promise;
    if (closed || (closing && type !== 'close'))
      throw new PluginDatabaseError('plugin-database-closed');
    const id = ++sequence;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: (value) => resolve(value as T), reject });
      try {
        worker.postMessage({ id, type, statements } satisfies PluginDatabaseRequest);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  };
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          request('close', []),
          new Promise<void>((_, reject) => {
            timer = setTimeout(
              () => reject(new PluginDatabaseError('plugin-database-close-timeout')),
              4000,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        fail(new PluginDatabaseError('plugin-database-closed'));
        await worker.terminate();
      }
    })();
    return closing;
  };
  const api: PluginDatabase = {
    all: (sql, params) =>
      request('statement', [{ sql, ...(params ? { params } : {}), result: 'all' }]),
    get: (sql, params) =>
      request('statement', [{ sql, ...(params ? { params } : {}), result: 'get' }]),
    run: (sql, params) =>
      request('statement', [{ sql, ...(params ? { params } : {}), result: 'run' }]),
    transaction: (statements) => request('transaction', statements),
    close,
  };
  return { ready: ready.promise, api, close };
}

/** 每个已启用插件持有一组连接，重复注册同名不同结构会失败。 */
export function createPluginStorage(options: {
  directory: string;
  pluginId: string;
  isActive: () => boolean;
  workerPath?: string;
}): PluginStorage & { dispose(): Promise<void> } {
  const registrations = new Map<
    string,
    { signature: string; connection: ReturnType<typeof connect>; opened: Promise<PluginDatabase> }
  >();
  let disposed = false;
  const assertActive = () => {
    if (disposed || !options.isActive()) throw new PluginDatabaseError('plugin-database-closed');
    if (!options.directory) throw new PluginDatabaseError('plugin-database-unavailable');
  };
  return {
    async openDatabase(input) {
      assertActive();
      pluginStorageId.parse(options.pluginId);
      const registration = databaseOptionsSchema.parse(input);
      const signature = JSON.stringify(registration);
      const previous = registrations.get(registration.name);
      if (previous) {
        if (previous.signature !== signature)
          throw new PluginDatabaseError('plugin-database-duplicate');
        return previous.opened;
      }
      const connection = connect(
        options.directory,
        options.pluginId,
        registration,
        options.workerPath,
      );
      const opened = connection.ready.then(() => {
        assertActive();
        const wrap =
          <A extends unknown[], R>(method: (...args: A) => Promise<R>) =>
          (...args: A) => {
            try {
              assertActive();
              return method(...args);
            } catch (error) {
              return Promise.reject(error);
            }
          };
        return {
          all: wrap(connection.api.all),
          get: wrap(connection.api.get),
          run: wrap(connection.api.run),
          transaction: wrap(connection.api.transaction),
          async close() {
            try {
              await connection.close();
            } finally {
              if (registrations.get(registration.name)?.connection === connection)
                registrations.delete(registration.name);
            }
          },
        } satisfies PluginDatabase;
      });
      registrations.set(registration.name, { signature, connection, opened });
      try {
        return await opened;
      } catch (error) {
        await connection.close().catch(() => {});
        if (registrations.get(registration.name)?.connection === connection)
          registrations.delete(registration.name);
        throw error;
      }
    },
    async dispose() {
      disposed = true;
      const results = await Promise.allSettled(
        [...registrations.values()].map(({ connection }) => connection.close()),
      );
      registrations.clear();
      const errors = results
        .filter((result) => result.status === 'rejected')
        .map((result) => result.reason);
      if (errors.length) throw new AggregateError(errors, '插件数据库关闭失败');
    },
  };
}
