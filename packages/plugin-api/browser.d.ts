import type { JsonValue } from './index.d.ts';
import type { PublicSpeechConfiguration } from './speech.d.ts';
export interface SpeechPanelContext {
  language: string;
  configuration: PublicSpeechConfiguration;
  overlayContainer: HTMLElement;
  updateOptions(values: Record<string, JsonValue>): void;
  setSecret(name: string, value: string | null): void;
  chooseFile(): Promise<string | null>;
  preview(text: string): Promise<void>;
  stopPlayback(): Promise<void>;
  action(
    name: string,
    input: JsonValue,
    onProgress?: (value: { fraction?: number; message?: string }) => void,
  ): Promise<JsonValue>;
  signal: AbortSignal;
}
export interface SpeechPanelModule {
  mount(
    container: HTMLElement,
    context: SpeechPanelContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}
export interface BackgroundContext {
  /** 宿主撤销背景时触发；插件应停止动画并释放资源。 */
  signal: AbortSignal;
  /** 接口版本 9：只允许调用所属插件的命令。 */
  command(method: string, payload?: JsonValue): Promise<JsonValue>;
  resourceBase: string;
  onVisibilityChange(listener: (visible: boolean) => void): () => void;
  /** 内容准备好后激活外观；null 恢复原生外观。shellDim 是 0–0.8 的外框额外加深，省略时为 0。 */
  setAppearance(
    value: { glass: boolean; opacity: number; blur: number; shellDim?: number } | null,
  ): void;
}
export interface BackgroundModule {
  mount(
    container: HTMLElement,
    context: BackgroundContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}

/** 可信插件的工作区面板；样式隔离不构成系统权限沙箱。 */
export interface WorkspacePanelContext {
  /** Host-owned reusable canvas; plugins persist documents through managed storage. */
  canvas?: import('./canvas.d.ts').CanvasService;
  /** 当前会话绑定的角色卡姓名；草稿使用所选角色。每次读取返回最新值，无角色时为 null。 */
  readonly characterName?: string | null;
  /** Uses the current conversation's model, character and reasoning settings. */
  startRun(toolId: string, message: string): Promise<boolean>;
  onRunStateChange(listener: (running: boolean) => void): () => void;
  language: string;
  mode: 'work' | 'chat' | 'learn' | 'group';
  sessionId: string | null;
  workspaceId: string | null;
  resourceBase: string;
  signal: AbortSignal;
  /** 注册时立即收到当前状态；隐藏时插件应暂停动画和声音。 */
  onVisibilityChange(listener: (visible: boolean) => void): () => void;
  /** 调用自身插件的后台命令，复用插件启停与生命周期管理。 */
  command(method: string, payload?: JsonValue): Promise<JsonValue>;
}
export interface WorkspacePanelModule {
  mount(
    container: HTMLElement,
    context: WorkspacePanelContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}

/** 插件管理页中的独立设置界面；不绑定聊天、不启动模型运行。 */
export interface SettingsPanelContext {
  language: string;
  resourceBase: string;
  signal: AbortSignal;
  command(method: string, payload?: JsonValue): Promise<JsonValue>;
}
export interface SettingsPanelModule {
  mount(
    container: HTMLElement,
    context: SettingsPanelContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}
