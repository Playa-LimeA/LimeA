import type { ConversationStore } from '../ports/conversation-store.ts';
import type { SandboxState } from '../../shared/contracts/workspaces.ts';

export interface SandboxSetupDriver {
  inspect(): Promise<'ready' | 'missing'>;
  install(): Promise<boolean>;
  recover(): Promise<void>;
  getBackend?(): 'mxc' | 'windows-acl' | null;
}
/** 初始化事实先持久保存；状态不阻塞模型聊天，也不隐式提供命令执行能力。 */
export function createSandboxSetup(
  store: ConversationStore,
  driver: SandboxSetupDriver,
  platform = process.platform,
) {
  let state: SandboxState = { status: 'checking', platform };
  let pending: Promise<SandboxState> | undefined;
  const prepare = async (retry: boolean): Promise<SandboxState> => {
    let attempted = false;
    try {
      const previous = await store.getSandboxSetup();
      attempted = previous?.attempted ?? false;
      state = { status: 'checking', platform };
      if ((await driver.inspect()) === 'missing') {
        if (attempted && !retry) throw new Error('sandbox-setup-retry-required');
        attempted = true;
        state = { status: 'installing', platform };
        await store.saveSandboxSetup({ attempted, state });
        if (!(await driver.install())) throw new Error('sandbox-setup-cancelled');
        if ((await driver.inspect()) !== 'ready') throw new Error('sandbox-setup-incomplete');
      }
      await driver.recover();
      const backend = driver.getBackend?.() ?? undefined;
      state = { status: 'ready', platform, ...(backend ? { backend } : {}) };
    } catch (error) {
      const code =
        error instanceof Error && /^sandbox-[a-z-]+$/.test(error.message)
          ? error.message
          : 'sandbox-setup-failed';
      state = { status: 'unavailable', platform, errorCode: code };
    }
    try {
      await store.saveSandboxSetup({ attempted, state });
    } catch {
      state = { status: 'unavailable', platform, errorCode: 'sandbox-state-save-failed' };
    }
    return { ...state };
  };
  return {
    getState: (): SandboxState => ({ ...state }),
    prepare(retry = false): Promise<SandboxState> {
      if (pending) return pending;
      pending = prepare(retry).finally(() => {
        pending = undefined;
      });
      return pending;
    },
    async dispose() {
      await pending;
    },
  };
}
