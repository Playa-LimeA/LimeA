import type { DatabaseSync } from 'node:sqlite';
import type { SyncMemoryStore } from '../../application/ports/memory-store.ts';
import { createMemoryManagement } from './memory-management.ts';
import { createMemoryJobs } from './memory-jobs.ts';
import { createMemoryPublisher } from './memory-publish.ts';
import { createMemoryWriteRepositories } from './memory-tools.ts';
import { createMemoryReaders } from './memory-read.ts';

export function createMemoryRepositories(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): SyncMemoryStore {
  return {
    ...createMemoryManagement(db, transact),
    ...createMemoryWriteRepositories(db, transact),
    ...createMemoryJobs(db, transact),
    ...createMemoryPublisher(db, transact),
    ...createMemoryReaders(db),
  };
}
