import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_APPEARANCE_SETTINGS } from '../../src/shared/contracts/appearance.ts';

/**
 * 逐条核对工具渲染的用例固定使用详细模式：精简模式运行中收起时间线，
 * 由活动行和摘要概括进度，见 process-density-electron.test.ts。
 */
export async function useDetailedProcess(userDataDir: string): Promise<void> {
  const filePath = join(userDataDir, 'settings', 'appearance.json');
  await mkdir(join(userDataDir, 'settings'), { recursive: true });
  await writeFile(
    filePath,
    JSON.stringify({ ...DEFAULT_APPEARANCE_SETTINGS, processDensity: 'detailed' }),
  );
}
