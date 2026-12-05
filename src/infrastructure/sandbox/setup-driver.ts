import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WindowsSandboxStatus } from '@anthropic-ai/sandbox-runtime';
import type { SandboxSetupDriver } from '../../application/projects/sandbox-setup.ts';
import { CommandError } from '../../shared/contracts/commands.ts';
import { loadMxcRuntime } from './mxc-runtime.ts';
import type { createPackagedWindowsSandboxHelper } from './packaged-windows-helper.ts';
import { linuxBwrapPath, probeBwrap } from '../commands/bwrap-process.ts';
import { probeWindowsAclSupport } from '../commands/windows-acl/win32-acl.ts';

export const SANDBOX_INSTALL_TIMEOUT_MS = 120_000;
export const SANDBOX_RECOVERY_TIMEOUT_MS = 30_000;
const execFileAsync = promisify(execFile);

export type WindowsSandboxBackend = 'mxc' | 'windows-acl';

export interface SandboxSetupDriverHooks {
  loadMxc?: (resources: string) => Promise<unknown>;
  probeWindowsAcl?: () => boolean;
}

export function createSandboxSetupDriver(
  skip = false,
  helperPath?: string,
  mxcResources?: string,
  exclusive?: <T>(action: () => Promise<T>) => Promise<T>,
  packagedHelper?: ReturnType<typeof createPackagedWindowsSandboxHelper>,
  hooks?: SandboxSetupDriverHooks,
): SandboxSetupDriver & { getWindowsBackend(): WindowsSandboxBackend | null } {
  const maintain = exclusive ?? (async <T>(action: () => Promise<T>) => action());
  const loadMxc = hooks?.loadMxc ?? loadMxcRuntime;
  const probeWindowsAcl = hooks?.probeWindowsAcl ?? probeWindowsAclSupport;
  let windowsBackend: WindowsSandboxBackend | null = null;
  const runtime = () => import('@anthropic-ai/sandbox-runtime');
  const executable = async (path = helperPath) => {
    const sdk = await runtime();
    return { sdk, srtWin: sdk.resolveSrtWin({ path: path ?? sdk.VENDORED_SRT_WIN_EXE }) };
  };
  const needsProvisioning = ({ user, wfp }: WindowsSandboxStatus) =>
    !user.provisioned ||
    !user.credPresent ||
    !user.groupExists ||
    !user.inSandboxGroup ||
    wfp.state === 'absent';
  const fenceInactive = (error: unknown) =>
    error instanceof Error && 'code' in error && error.code === 'wfp_fence_inactive';
  return {
    getWindowsBackend: () => windowsBackend,
    getBackend: () => windowsBackend,
    async inspect() {
      windowsBackend = null;
      if (skip) throw new Error('sandbox-test-disabled');
      const sdk = await runtime();
      if (process.platform === 'win32') {
        if (mxcResources) {
          let mxcUnsupported = false;
          try {
            await loadMxc(mxcResources);
          } catch (error) {
            // 仅当 MXC 资源校验通过且确认宿主系统不支持 base-container 时才回退 windows-acl；
            // 资源缺失或摘要不匹配严禁降级。
            if (error instanceof CommandError && error.code === 'SANDBOX_PLATFORM_UNSUPPORTED')
              mxcUnsupported = true;
            else throw new Error('sandbox-mxc-unavailable', { cause: error });
          }
          if (mxcUnsupported) {
            if (!probeWindowsAcl()) throw new Error('sandbox-platform-unsupported');
            windowsBackend = 'windows-acl';
            return 'ready';
          }
        }
        const path = packagedHelper ? await packagedHelper.resolve() : helperPath;
        if (path === null) return 'missing';
        const { srtWin } = await executable(path);
        const status = await sdk.checkWindowsSandboxStatusAsync({ srtWin });
        if (needsProvisioning(status)) return 'missing';
        try {
          await sdk.verifyWindowsWfpEgress({ srtWin });
        } catch (error) {
          if (packagedHelper && fenceInactive(error)) return 'missing';
          throw new Error('sandbox-wfp-verification-failed', { cause: error });
        }
        windowsBackend = 'mxc';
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
        // The pinned upstream install leaves a complete matching configuration
        // alone, and fills missing configuration within the same elevation.
        if (packagedHelper) return packagedHelper.deploy();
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
        if (process.platform !== 'win32' || windowsBackend === 'windows-acl') return;
        const { srtWin } = await executable(await packagedHelper?.requirePath());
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
