/** 图片省略状态与工具结果分开保存；重新读取同一图片会产生新的工具执行。 */
export interface ImageContextStore {
  listImageOmissions(sessionId: string): Promise<string[]>;
  /** 工具图片与用户附件图片的省略决定在同一事务提交。 */
  omitImageOccurrences(input: {
    runId: string;
    executionIds: string[];
    attachmentIds?: string[];
  }): Promise<void>;
}
