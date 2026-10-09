export type StartupPhase = 'starting' | 'shell-ready' | 'failed' | 'quitting';

export interface StartupState {
  phase: StartupPhase;
  revision: number;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  versions: {
    electron: string;
    node: string;
    chrome: string;
  };
}

export interface DesktopApi {
  getAppInfo(): Promise<AppInfo>;
  getStartupState(): Promise<StartupState>;
  onStartupStateChanged(listener: (state: StartupState) => void): () => void;
}
