import type { AskInput, AskResult } from '../../shared/contracts/tools/ask.ts';
import type { ToolScope } from './tool.ts';
export interface QuestionServicePort {
  ask(input: AskInput, scope: ToolScope): Promise<AskResult>;
}
