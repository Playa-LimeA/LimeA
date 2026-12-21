/** 游戏中心只识别这一种本地空白窗口请求。 */
export const computerFrame = 'limea-world-computer';

/** 仅游戏中心主框架可以控制本局已打开的电脑，无窗口选择参数。 */
export const computerControl = 'limea-world:computer:control';
export const computerMaximized = 'limea-world:computer:maximized';

export const computerSearch = 'limea-world:computer:search';

export interface SearchRequest {
  // 空版本创建新索引。后续只发送变化的行，空字符串代表删除。
  version: string;
  ids: number[];
  texts: string[];
  terms: string[];
}
export interface SearchResponse {
  version: string;
  rows: number[];
}

export interface ComputerControls {
  search(request: SearchRequest): Promise<SearchResponse | null>;
  minimize(): void;
  toggleMaximize(): void;
  onMaximizedChange(listener: (maximized: boolean) => void): () => void;
}
