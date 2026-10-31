import type { AskInput, AskResult } from '../../shared/contracts/tools/ask.ts';
import type { PopQuizInput, PopQuizResult } from '../../shared/contracts/tools/pop-quiz.ts';
import type { ToolScope } from './tool.ts';
export interface QuestionServicePort {
  ask(input: AskInput, scope: ToolScope): Promise<AskResult>;
  popQuiz(input: PopQuizInput, scope: ToolScope): Promise<PopQuizResult>;
}
