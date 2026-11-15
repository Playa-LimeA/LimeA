import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { SandboxSetupDriver } from '../../application/projects/sandbox-setup';
import { loadMxcRuntime } from './mxc-runtime';
import { linuxBwrapPath, probeBwrap } from '../commands/bwrap-process';

export const SANDBOX_INSTALL_TIMEOUT_MS = 120_000;
export const SANDBOX_RECOVERY_TIMEOUT_MS = 30_000;
const execFileAsync = promisify(execFile);
export function createSandboxSetupDriver(
  skip = false,
  helperPath?: string,
  mxcResources?: string,
  exclusive?: <T>(action: () => Promise<T>) => Promise<T>,
): SandboxSetupDriver {
  const maintain = exclusive ?? (async <T>(action: () => Promise<T>) => action());
  const runtime = () => import('@anthropic-ai/sandbox-runtime');
  const executable = async () => {
    const sdk = await runtime();
    return { sdk, srtWin: sdk.resolveSrtWin({ path: helperPath ?? sdk.VENDORED_SRT_WIN_EXE }) };
  };
  return {
    async inspect() {
      if (skip) throw new Error('sandbox-test-disabled');
      const sdk = await runtime();
      if (process.platform === 'win32') {
        if (mxcResources) {
          try {
            await loadMxcRuntime(mxcResources);
          } catch {
            throw new Error('sandbox-mxc-unavailable');
          }
        }
        const { srtWin } = await executable();
        const status = await sdk.checkWindowsSandboxStatusAsync({ srtWin });
        if (
          !status.user.provisioned ||
          !status.user.credPresent ||
          !status.user.groupExists ||
          !status.user.inSandboxGroup ||
          status.wfp.state === 'absent'
        )
          return 'missing';
        await sdk.verifyWindowsWfpEgress({ srtWin });
      } else if (process.platform === 'linux') {
        // Linux 使用系统 bubblewrap 隔离，不依赖上游运行库的 socat、ripgrep 检查。
        const result = await probeBwrap(linuxBwrapPath());
        if (result === 'missing') throw new Error('sandbox-dependencies-missing');
        if (result === 'denied') throw new Error('sandbox-platform-unsupported');
      } else {
        if (!sdk.SandboxManager.isSupportedPlatform())
          throw new Error('sandbox-platform-unsupported');
        const dependencies = await sdk.SandboxManager.checkDependenciesAsync();
        if (dependencies.errors.length) throw new Error('sandbox-dependencies-missing');
      }
      return 'ready';
    },
    install() {
      return maintain(async () => {
        if (process.platform !== 'win32') throw new Error('sandbox-dependencies-missing');
        const { sdk, srtWin } = await executable();
        const result = await sdk.installWindowsSandboxAsync({
          timeoutMs: SANDBOX_INSTALL_TIMEOUT_MS,
          srtWin,
        });
        return !result.cancelled;
      });
    },
    recover() {
      return maintain(async () => {
        if (process.platform !== 'win32') return;
        const { srtWin } = await executable();
        // 固定辅助程序与参数，不接收模型或界面提供的任意命令。
        await execFileAsync(srtWin.exe, [...srtWin.prependArgs, 'acl', 'recover', '--json'], {
          windowsHide: true,
          timeout: SANDBOX_RECOVERY_TIMEOUT_MS,
          maxBuffer: 256 * 1024,
        });
      });
    },
  };
}
