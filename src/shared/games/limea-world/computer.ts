/** 游戏中心只识别这一种本地空白窗口请求。 */
export const computerFrame = 'limea-world-computer';

/** 仅游戏中心主框架可以控制本局已打开的电脑，无窗口选择参数。 */
export const computerControl = 'limea-world:computer:control';
export const computerMaximized = 'limea-world:computer:maximized';

export interface ComputerControls {
  minimize(): void;
  toggleMaximize(): void;
  onMaximizedChange(listener: (maximized: boolean) => void): () => void;
}
