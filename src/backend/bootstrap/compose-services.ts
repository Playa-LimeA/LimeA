import { join } from 'node:path';
import { createDatabaseClient } from '../../infrastructure/database/client';
import { createChatService } from '../../application/conversations/chat-service';
import { createRunController } from '../../harness';
import { createModelDriver } from './model-driver';
import type { DatabaseProgress } from '../../shared/contracts/database';
import type { ChatEvent } from '../../shared/contracts/chat';

export function composeServices(options: {
  dataDirectory: string;
  entryDirectory: string;
  onProgress: (value: DatabaseProgress) => void;
  onFailure: (error: Error) => void;
  onChatEvent: (event: ChatEvent) => void;
}) {
  const database = createDatabaseClient({
    databasePath: join(options.dataDirectory, 'limea.sqlite'),
    migrationsDirectory: join(options.entryDirectory, 'database-migrations'),
    workerPath: join(options.entryDirectory, 'database-worker.cjs'),
    onProgress: options.onProgress,
    onFailure: options.onFailure,
  });
  const runs = createRunController({ store: database.store, emit: options.onChatEvent });
  const chat = createChatService({ conversations: database.store, runs, createModelDriver });
  return {
    ready: database.ready,
    conversations: database.store,
    chat,
    async dispose() {
      let failure: unknown;
      try {
        await chat.dispose();
      } catch (error) {
        failure = error;
      }
      try {
        await database.close();
      } catch (error) {
        failure ??= error;
      }
      if (failure) throw failure;
    },
  };
}
