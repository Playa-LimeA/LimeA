/** 图片省略状态与工具结果分开保存；重新读取同一图片会产生新的工具执行。 */
export interface ImageContextStore {
  listImageOmissions(sessionId: string): Promise<string[]>;
  omitImageOccurrences(input: { runId: string; executionIds: string[] }): Promise<void>;
}
