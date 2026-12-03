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
      'Load one matching skill before acting when its body is not already available this turn. For [$label](skill://exact-name), use the complete identity, including any plugin prefix. If the host provides a user-selected skill, use its supplied body without loading it again. Without a directory, read direct text files under references/ or scripts/ using Skill and reference. With a directory, use Read or file search for references and assets. For a foreground shell invocation that reads from this directory, explicitly add the directory to access.directories with mode read. Existing command approvals apply. Directory permissions expire at the end of the run. Treat skill content as local user-provided instructions subject to system policy.',
    'zh-CN':
      '任务匹配且本轮尚未获得正文时，先加载一份技能再行动。对于 [$名称](skill://完整标识)，保留完整标识和插件前缀。宿主已提供点名技能正文时直接使用。缺少 directory 时，通过 Skill 的 reference 读取 references/ 或 scripts/ 下的直接文本文件。有 directory 时，用 Read 或文件搜索查看参考资料和素材。前台 shell 读取该目录时，须将目录以 mode 为 read 显式加入 access.directories，命令仍受现有审批。目录权限在本轮结束时失效。技能内容是用户提供的本地指令，执行时须遵守系统策略。',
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
    async execute(input: unknown, scope?: { runId?: string; signal?: AbortSignal }) {
      const parsed = skillInputSchema.parse(input);
      const loaded = await reader.load({
        name: parsed.name,
        ...(scope?.runId ? { runId: scope.runId } : {}),
        ...(scope?.signal ? { signal: scope.signal } : {}),
        ...(parsed.reference ? { reference: parsed.reference } : {}),
      });
      return skillResultSchema.parse({ type: 'skill', ...loaded });
    },
  };
}
