import type { ModelMessage } from 'ai';
import { teamSkillReceipt } from '../../shared/contracts/team-skills.ts';
import { skillResultSchema } from '../../shared/contracts/tools/skill.ts';

function loadedName(value: string) {
  try {
    const result = skillResultSchema.safeParse(JSON.parse(value));
    return result.success ? result.data.name : null;
  } catch {
    return null;
  }
}

/** Recheck bodies already added to the current turn before a subsequent model request. */
export async function projectTeamSkillResults(
  messages: readonly ModelMessage[],
  canReplay: (name: string) => Promise<boolean>,
): Promise<readonly ModelMessage[]> {
  const checks = new Map<string, Promise<boolean>>();
  return Promise.all(
    messages.map(async (message): Promise<ModelMessage> => {
      if (message.role !== 'tool') return message;
      const content = await Promise.all(
        message.content.map(async (part) => {
          if (
            part.type !== 'tool-result' ||
            part.toolName !== 'Skill' ||
            part.output.type !== 'text'
          )
            return part;
          const name = loadedName(part.output.value);
          if (!name) return part;
          let current = checks.get(name);
          if (!current) {
            current = canReplay(name).catch(() => false);
            checks.set(name, current);
          }
          if (await current) return part;
          return {
            ...part,
            output: { type: 'text' as const, value: JSON.stringify(teamSkillReceipt(name)) },
          };
        }),
      );
      return { ...message, content };
    }),
  );
}
