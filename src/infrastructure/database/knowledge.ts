import type { DatabaseSync } from 'node:sqlite';
import type { SyncKnowledgeStore, Transact } from './knowledge/records.ts';
import { createKnowledgeBases } from './knowledge/bases.ts';
import { createKnowledgeSources } from './knowledge/sources.ts';
import { createKnowledgeTasks } from './knowledge/tasks.ts';
import { createKnowledgeEvidence } from './knowledge/evidence.ts';
import { createKnowledgePages } from './knowledge/pages.ts';
import { createKnowledgeSearch } from './knowledge/search.ts';
import { createKnowledgeLifecycle } from './knowledge/lifecycle.ts';

export function createKnowledgeRepositories(
  db: DatabaseSync,
  transact: Transact,
): SyncKnowledgeStore {
  const pages = createKnowledgePages(db, transact);
  return {
    ...createKnowledgeBases(db, transact),
    ...createKnowledgeSources(db, transact),
    ...createKnowledgeTasks(db, transact),
    ...createKnowledgeEvidence(db, transact, pages.getKnowledgePage),
    ...pages,
    ...createKnowledgeSearch(db, transact),
    ...createKnowledgeLifecycle(db, transact),
  };
}
