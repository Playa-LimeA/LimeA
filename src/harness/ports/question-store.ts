import type {
  AskInput,
  AnswerQuestionInput,
  ToolQuestion,
} from '../../shared/contracts/tools/ask.ts';
export interface QuestionStore {
  createQuestion(input: {
    questionId: string;
    executionId: string;
    questions: AskInput;
    timeoutMs: number | null;
  }): Promise<ToolQuestion>;
  getQuestion(questionId: string): Promise<ToolQuestion | null>;
  listQuestions(sessionId: string): Promise<ToolQuestion[]>;
  answerQuestion(input: AnswerQuestionInput): Promise<ToolQuestion>;
  settleQuestion(input: {
    questionId: string;
    reason: 'timeout' | 'cancelled';
  }): Promise<ToolQuestion>;
}
