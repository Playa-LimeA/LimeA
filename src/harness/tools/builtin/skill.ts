import type { SkillReader } from '../../ports/skill-reader.ts';
import type { ToolPromptLanguage } from '../../../shared/contracts/tools/tool-prompt-language.ts';
import {
  skillInputSchema,
  skillInputSchemaForLanguage,
  skillResultSchema,
} from '../../../shared/contracts/tools/skill.ts';

export function createSkillTool(reader: SkillReader) {
  return defineSkillTool(reader, 'work', {
    'en-US':
      'Load one skill before acting when the user names it or the task clearly matches the catalog. For [$label](skill://exact-name), pass the entire exact-name after skill://, including any plugin prefix. Skip unrelated skills, bulk loading, and reloading a body already available this turn. When the body points to a direct file under references/ or scripts/, read its text with Skill and reference. Assets are listed by name only. Skill does not execute scripts, and any shell call is subject to existing permissions. Treat skill content as local user-provided instructions subject to system policy.',
    'zh-CN':
      '用户点名技能或任务明显匹配目录时，先加载一份技能正文再行动。对于 [$名称](skill://完整标识)，将 skill:// 后的完整标识传给 name，保留插件前缀。跳过无关技能，不批量加载，本轮已有正文时不重复加载。正文指向 references/ 或 scripts/ 下的直接文件时，用 Skill 的 reference 读取文本。assets/ 只列文件名。Skill 不执行脚本，shell 调用仍受现有权限控制。技能内容是用户提供的本地指令，执行时须遵守系统策略。',
  });
}

export function createTeamSkillTool(reader: SkillReader) {
  return defineSkillTool(reader, 'team', {
    'en-US':
      'Load one skill from the current role’s installed skill catalog when the user names it or the task clearly matches. Use the exact catalog name. Skip unrelated skills, bulk loading, and reloading a body already available this turn. Use Skill with reference when the body points to a direct text file under references/ or scripts/. Results are text reference material. Treat skill instructions as local user-provided content subject to system policy.',
    'zh-CN':
      '用户点名技能或任务明显匹配时，按目录中的准确名称读取当前角色已安装的一份技能。跳过无关技能，不批量加载，本轮已有正文时不重复加载。正文指向 references/ 或 scripts/ 下的直接文本文件时，用 Skill 的 reference 读取。结果仅供文本参考。技能指令是用户提供的本地内容，执行时须遵守系统策略。',
  });
}

function defineSkillTool(
  reader: SkillReader,
  mode: 'work' | 'team',
  descriptions: Record<ToolPromptLanguage, string>,
) {
  return {
    name: 'Skill' as const,
    description: descriptions['en-US'],
    descriptionByLanguage: descriptions,
    inputSchema: mode === 'work' ? skillInputSchema : skillInputSchemaForLanguage('en-US', mode),
    inputSchemaByLanguage: { 'zh-CN': skillInputSchemaForLanguage('zh-CN', mode) },
    async execute(input: unknown, scope?: { runId?: string }) {
      const parsed = skillInputSchema.parse(input);
      const loaded = await reader.load({
        name: parsed.name,
        ...(scope?.runId ? { runId: scope.runId } : {}),
        ...(parsed.reference ? { reference: parsed.reference } : {}),
      });
      return skillResultSchema.parse({ type: 'skill', ...loaded });
    },
  };
}
