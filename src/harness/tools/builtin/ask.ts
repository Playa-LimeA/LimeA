import type { ToolDefinition } from '../../ports/tool.ts';
import type { QuestionServicePort } from '../../ports/question-service.ts';
import {
  askInputSchema,
  parseAskInput,
  parseTeamWorkAskInput,
  teamWorkAnswerInputSchema,
  teamWorkAskInputSchema,
  type AskAnswer,
  type AskResult,
  type TeamWorkAskInput,
} from '../../../shared/contracts/tools/ask.ts';
import type { ToolScope } from '../../ports/tool.ts';
export function createAskTool(questions: QuestionServicePort): ToolDefinition {
  return {
    name: 'Ask',
    description:
      'Ask the user only when a decision or missing information is required to continue. Use a reasonable default without asking when possible. Use this tool, not a final reply, for questions that must be answered before continuing the current task. Ask 1-4 questions. Use unique question ids; single and multi questions need 2-8 distinct options, text questions have no options. Put a recommended option first and suffix its label with (Recommended). Selected labels are returned with this suffix and outer whitespace removed. The UI lets the user attach an optional note to the chosen option(s), with one note for the whole multi-select question, or choose an extra "other" option and write a free-form answer; custom is only that free-form answer. All questions must be answered or explicitly skipped before submission. Timeout or a skip is never approval. Tools run sequentially; generate any operation that depends on the answer only in the next model step.',
    descriptionByLanguage: {
      'zh-CN':
        '只在缺少必要决策或信息、无法继续任务时询问用户；有合理默认值时自行决定。需要回答后继续当前任务时调用本工具，不用最终回复提问。一次1至4题，问题id唯一；单选和多选各2至8个明确选项，开放题用text且不带选项。推荐项放首位，标签末尾加（推荐）；回传选项会去掉推荐后缀和两端空白，规范标签须唯一。用户可为所选选项附加一条补充说明（多选题的说明作用于整题），或选择“其他”自行填写答案；custom 只表示该自填答案。整批完成或显式跳过后才提交。超时或跳过绝不代表批准。工具按顺序执行；依赖答案才能决定的操作必须留到收到答案后的下一步生成。',
    },
    inputSchema: askInputSchema,
    execute: (input, scope) => questions.ask(parseAskInput(input), scope),
  };
}

export function createTeamWorkAskTool(questions: {
  askTeamWork(input: TeamWorkAskInput, scope: ToolScope): Promise<AskResult>;
}): ToolDefinition {
  return {
    name: 'Ask',
    description:
      'Ask the user only the Work questions that you cannot answer in scope. Copy their original question IDs, text, types and options exactly. Put your answers for all omitted questions in roleAnswers. The host forwards the combined answers to the same Work step when the user submits.',
    descriptionByLanguage: {
      'zh-CN':
        '只向用户转问你无法在已交办范围内确定的 Work 原题，逐字保留题号、题目类型、原题及选项。将其余各题的准确答案放入 roleAnswers。用户提交后由宿主合并并唤醒原 Work 步骤。',
    },
    inputSchema: teamWorkAskInputSchema,
    execute: (input, scope) => questions.askTeamWork(parseTeamWorkAskInput(input), scope),
  };
}

export function createTeamWorkAnswerTool(questions: {
  answerTeamWork(
    answers: AskAnswer[],
    scope: ToolScope,
  ): Promise<{
    type: 'team-work-answer';
    status: 'answered' | 'timeout' | 'cancelled' | 'expired';
  }>;
}): ToolDefinition {
  return {
    name: 'TeamWorkAnswer',
    description:
      'Answer every original Work question on this wakeup from explicit user context or reversible decisions within the assignment. For selected answers use original option labels without the recommendation marker. Use Ask when any question needs the user.',
    descriptionByLanguage: {
      'zh-CN':
        '依据用户已明确的信息或已交办范围内可逆的执行决策，回答本次唤醒里的全部 Work 原题。选项标签使用不带推荐后缀的原选项。任一题需要用户决定时用 Ask。',
    },
    inputSchema: teamWorkAnswerInputSchema,
    execute: (input, scope) =>
      questions.answerTeamWork(teamWorkAnswerInputSchema.parse(input).answers, scope),
  };
}
