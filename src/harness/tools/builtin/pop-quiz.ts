import type { ToolDefinition } from '../../ports/tool.ts';
import type { QuestionServicePort } from '../../ports/question-service.ts';
import { parsePopQuizInput, popQuizInputSchema } from '../../../shared/contracts/tools/pop-quiz.ts';

export function createPopQuizTool(questions: QuestionServicePort): ToolDefinition {
  return {
    name: 'PopQuiz',
    description:
      'Use action=ask (default) to publish 1-3 recall questions about material already covered. Do not include answer keys or explanations in questions. After receiving pop-quiz-answer with source=user, you MUST call this tool again with action=grade, the returned quizId, and grades for EVERY original question id before your final reply. Each grade needs verdict=correct/incorrect/uncertain and a concise explanation; include referenceAnswer when useful. Skipped answers and insufficient evidence must be uncertain. Do not guess, grade a different quiz, or publish new questions while grading. The grade action saves and displays feedback immediately, then waits for the user to click Continue learning before returning. Only after it returns may you continue teaching or publish another quiz. With source=timeout, acknowledge the timeout without grading.',
    descriptionByLanguage: {
      'zh-CN':
        'action=ask（默认）围绕已讨论材料出1至3道单选、多选或简答题，出题参数不得包含答案键或解析。收到 source=user 的 pop-quiz-answer 后，必须在最终回复前再次调用本工具：action=grade，使用返回的 quizId，为每个原始题目 id 提供 grades。每题包含 verdict（correct正确、incorrect错误、uncertain不确定）和简洁的 explanation，必要时补 referenceAnswer 参考答案。跳过或依据不足的题目必须是不确定，不猜测，不批改其他抽查，不在批改动作中重新出题。grade 动作会立即保存展示批改，但会等待用户点击“继续学习”才返回；返回后才继续讲解或再次出题。source=timeout 时说明超时，不提交批改。',
    },
    inputSchema: popQuizInputSchema,
    execute: (input, scope) => questions.popQuiz(parsePopQuizInput(input), scope),
  };
}
