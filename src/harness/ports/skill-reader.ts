import type { SkillResult } from '../../shared/contracts/tools/skill.ts';

export type SkillLoad = Omit<SkillResult, 'type'>;

/** Local instruction loader used by the model-facing Skill tool. */
export interface SkillReader {
  load(input: {
    name: string;
    reference?: string;
    runId?: string;
    signal?: AbortSignal;
  }): Promise<SkillLoad>;
}
