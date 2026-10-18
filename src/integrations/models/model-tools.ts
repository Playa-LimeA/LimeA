import { tool, type FlexibleSchema, type ToolSet } from 'ai';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';

/** 只声明模型参数；execute 由持久化调度器调用，不能交给 SDK 自动派发。 */
export function createModelTools(
  definitions: readonly {
    name: string;
    description: string;
    descriptionByLanguage?: Partial<Record<ToolPromptLanguage, string>>;
    inputSchema: FlexibleSchema<unknown>;
    inputSchemaByLanguage?: Partial<Record<ToolPromptLanguage, FlexibleSchema<unknown>>>;
  }[],
  language: ToolPromptLanguage = 'en-US',
): ToolSet {
  return Object.fromEntries(
    definitions.map((definition) => [
      definition.name,
      tool({
        description: definition.descriptionByLanguage?.[language] ?? definition.description,
        inputSchema: definition.inputSchemaByLanguage?.[language] ?? definition.inputSchema,
      }),
    ]),
  );
}
