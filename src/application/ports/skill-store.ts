/** Durable skill preference storage. Definitions stay on disk; only the toggle is persisted. */

export interface SkillPreference {
  skillId: string;
  enabled: boolean;
  updatedAt: number;
}

export interface SkillStore {
  listSkillPreferences(): Promise<SkillPreference[]>;
  setSkillEnabled(input: { skillId: string; enabled: boolean }): Promise<SkillPreference>;
  removeSkillPreference(skillId: string): Promise<void>;
}
