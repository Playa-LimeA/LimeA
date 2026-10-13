import { tool, type FlexibleSchema, type ToolSet } from 'ai';

/** 只声明模型参数；execute 由持久化调度器调用，不能交给 SDK 自动派发。 */
export function createModelTools(
  definitions: readonly {
    name: string;
    description: string;
    inputSchema: FlexibleSchema<unknown>;
  }[],
): ToolSet {
  return Object.fromEntries(
    definitions.map((definition) => [
      definition.name,
      tool({ description: definition.description, inputSchema: definition.inputSchema }),
    ]),
  );
}
