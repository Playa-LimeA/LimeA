import type { ToolDefinition } from '../../ports/tool.ts';
import type { QuestionServicePort } from '../../ports/question-service.ts';
import { askInputSchema, parseAskInput } from '../../../shared/contracts/tools/ask.ts';
export function createAskTool(questions: QuestionServicePort): ToolDefinition {
  return {
    name: 'Ask',
    description:
      'Ask the user only when a decision or missing information is required to continue. Use a reasonable default without asking when possible. Use this tool, not a final reply, for questions that must be answered before continuing the current task. Ask 1-4 questions. Use unique question ids; single and multi questions need 2-8 distinct options, text questions have no options. Put a recommended option first and suffix its label with (Recommended). Selected labels are returned with this suffix and outer whitespace removed. The UI supports custom text or explicit skips, and requires all questions to be answered or explicitly skipped before submission. Timeout or a skip is never approval. Tools run sequentially; generate any operation that depends on the answer only in the next model step.',
    descriptionByLanguage: {
      'zh-CN':
        '只在缺少必要决策或信息、无法继续任务时询问用户；有合理默认值时自行决定。需要回答后继续当前任务时调用本工具，不用最终回复提问。一次1至4题，问题id唯一；单选和多选各2至8个明确选项，开放题用text且不带选项。推荐项放首位，标签末尾加（推荐）；回传选项会去掉推荐后缀和两端空白，规范标签须唯一。用户可自定义回答或显式跳过，整批完成后才提交。超时或跳过绝不代表批准。工具按顺序执行；依赖答案才能决定的操作必须留到收到答案后的下一步生成。',
    },
    inputSchema: askInputSchema,
    execute: (input, scope) => questions.ask(parseAskInput(input), scope),
  };
}
