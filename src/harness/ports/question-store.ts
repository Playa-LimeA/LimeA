import type {
  AskAnswer,
  AskInput,
  AnswerQuestionInput,
  ToolQuestion,
} from '../../shared/contracts/tools/ask.ts';
export interface QuestionStore {
  createQuestion(input: {
    questionId: string;
    executionId: string;
    toolName?: 'Ask' | 'PopQuiz' | 'BrowserControl';
    questions: AskInput;
    roleAnswers?: AskAnswer[];
    timeoutMs: number | null;
  }): Promise<ToolQuestion>;
  getQuestion(questionId: string): Promise<ToolQuestion | null>;
  continuePopQuiz(
    input: import('../../shared/contracts/tools/pop-quiz.ts').ContinuePopQuizInput,
  ): Promise<ToolQuestion>;
  gradePopQuiz(input: {
    questionId: string;
    executionId: string;
    runId: string;
    grades: import('../../shared/contracts/tools/pop-quiz.ts').PopQuizGrade[];
  }): Promise<ToolQuestion>;
  listQuestions(sessionId: string): Promise<ToolQuestion[]>;
  answerQuestion(input: AnswerQuestionInput): Promise<ToolQuestion>;
  answerTeamWorkQuestion(input: {
    executionId: string;
    answers: AskAnswer[];
  }): Promise<ToolQuestion>;
  settleQuestion(input: {
    questionId: string;
    reason: 'timeout' | 'cancelled';
  }): Promise<ToolQuestion>;
}
