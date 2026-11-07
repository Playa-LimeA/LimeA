import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { skillNameSchema } from '../../shared/contracts/skills.ts';
import type { SkillPreference, SkillStore } from '../../application/ports/skill-store.ts';

type SyncSkillStore = {
  [K in keyof SkillStore]: (
    ...args: Parameters<SkillStore[K]>
  ) => Awaited<ReturnType<SkillStore[K]>>;
};

// The colon reserves plugin preference keys separately from all valid local skill names.
const skillIdSchema = z.union([skillNameSchema, z.string().regex(/^plugin:[a-f0-9]{48}$/)]);
const setEnabledInput = z.object({ skillId: skillIdSchema, enabled: z.boolean() }).strict();

export function createSkillRepositories(db: DatabaseSync): SyncSkillStore {
  return {
    listSkillPreferences() {
      const rows = db
        .prepare(
          'SELECT skill_id AS skillId, enabled, updated_at AS updatedAt FROM skills ORDER BY skill_id',
        )
        .all() as unknown as Array<{
        skillId: string;
        enabled: number;
        updatedAt: number;
      }>;
      return rows.map((row): SkillPreference => ({
        skillId: String(row.skillId),
        enabled: Boolean(row.enabled),
        updatedAt: Number(row.updatedAt),
      }));
    },
    setSkillEnabled(input) {
      const parsed = setEnabledInput.parse(input);
      const updatedAt = Date.now();
      db.prepare(
        'INSERT INTO skills(skill_id, enabled, updated_at) VALUES (?, ?, ?) ON CONFLICT(skill_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at',
      ).run(parsed.skillId, parsed.enabled ? 1 : 0, updatedAt);
      return { skillId: parsed.skillId, enabled: parsed.enabled, updatedAt };
    },
    removeSkillPreference(skillId) {
      db.prepare('DELETE FROM skills WHERE skill_id = ?').run(skillIdSchema.parse(skillId));
    },
  };
}
