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

export interface PluginPromptDraft {
  label: string;
  content: string;
}

export interface WorkspacePanelCharacter {
  readonly name: string | null;
  readonly avatar: string | null;
  /** 仅向同时声明角色头像与小镇状态权限的陪伴小镇标签提供。空白角色为 null。 */
  readonly characterId?: string | null;
}

/** 可信插件的工作区面板；样式隔离不构成系统权限沙箱。 */
export interface WorkspacePanelContext {
  readonly windows?: PluginWindows;
  /** 可选：向当前草稿追加紧凑提示并聚焦，不发送。标签≤40字，正文≤6000字；拒绝时返回 false。 */
  insertPrompt?(prompt: PluginPromptDraft): boolean;
  /** Host-owned reusable canvas; plugins persist documents through managed storage. */
  canvas?: import('./canvas.d.ts').CanvasService;
  /** 当前会话绑定的角色卡姓名；草稿使用所选角色。每次读取返回最新值，无角色时为 null。 */
  readonly characterName?: string | null;
  /** 仅限已声明角色头像能力的陪伴小镇标签。可见时接收当前角色快照。 */
  onCharacterChange?(listener: (character: WorkspacePanelCharacter) => void): () => void;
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

export type TeamOfficeActivity =
  | 'waiting-approval'
  | 'waiting-user'
  | 'waiting-role'
  | 'working'
  | 'replying'
  | 'queued'
  | 'idle'
  | 'unknown';
export interface TeamOfficeMember {
  readonly characterId: string;
  readonly name: string;
  readonly avatar: string | null;
  readonly seatIndex: number | null;
  readonly isAssistant: boolean;
  readonly activity: TeamOfficeActivity;
}
export interface TeamOfficeSnapshot {
  readonly companyName: string;
  /** 当前办公室主动声明使用的本机用户头像；null 表示用户尚未设置。 */
  readonly selfAvatar?: string | null;
  readonly rosterState: 'loading' | 'ready' | 'failed';
  readonly activityState: 'loading' | 'ready' | 'failed';
  /** 为 true 时宿主暂时无法写入席位：普通成员的 seatIndex 亦为 null，助理身份按 member.isAssistant 区分。旧插件可忽略。 */
  readonly seatsUnavailable?: boolean;
  readonly members: readonly TeamOfficeMember[];
}
/** 接口版本 15，作用域为当前团队，成员快照仅在面板可见时推送。 */
export interface TeamOfficePanelContext {
  readonly language: string;
  readonly resourceBase: string;
  readonly signal: AbortSignal;
  onVisibilityChange(listener: (visible: boolean) => void): () => void;
  subscribe(listener: (snapshot: TeamOfficeSnapshot) => void): () => void;
  openMember(characterId: string): Promise<boolean>;
}
export interface TeamOfficePanelModule {
  mount(
    container: HTMLElement,
    context: TeamOfficePanelContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}

/** 版本 18，主窗口中处于活动状态的声明方可以使用。 */
export interface PluginWindows {
  /** 直接响应用户点击调用。已打开的窗口会恢复并聚焦。失败时检查 error.code。 */
  open(id: string): Promise<'opened' | 'focused'>;
}
export interface PluginWindowContext {
  readonly windowId: string;
  readonly language: string;
  readonly resourceBase: string;
  readonly signal: AbortSignal;
  command(method: string, payload?: JsonValue): Promise<JsonValue>;
  onVisibilityChange(listener: (visible: boolean) => void): () => void;
  close(): Promise<void>;
}
export interface PluginWindowModule {
  mount(
    container: HTMLElement,
    context: PluginWindowContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}
/** 插件管理页中的独立设置界面；不绑定聊天、不启动模型运行。 */
export interface SettingsPanelContext {
  readonly windows?: PluginWindows;
  language: string;
  resourceBase: string;
  signal: AbortSignal;
  command(method: string, payload?: JsonValue): Promise<JsonValue>;
  /** 宿主主题控件；可选以兼容旧宿主。挂载点须位于本设置面板内，关闭面板时自动销毁。 */
  controls?: SettingsControls;
}
/** 宿主公开的图标名称；不开放任意模块导入或远程图标加载。 */
export type PluginIconName =
  | 'blocks'
  | 'circle-check'
  | 'circle-dashed'
  | 'external-link'
  | 'file-text'
  | 'link'
  | 'list-tree'
  | 'message-square'
  | 'refresh-cw'
  | 'search'
  | 'shield-check'
  | 'unplug';
/** 标签同时作为控件的无障碍名称；插件无需携带宿主组件或界面框架。 */
export type SettingsControl =
  | ({ label: string; disabled?: boolean } & (
      | {
          type: 'button';
          variant?: 'default' | 'outline' | 'secondary' | 'ghost';
          icon?: PluginIconName;
          onPress(): void;
        }
      | {
          type: 'switch';
          checked: boolean;
          onCheckedChange(checked: boolean): void;
        }
      | {
          type: 'select';
          value: string;
          options: { value: string; label: string; disabled?: boolean }[];
          onValueChange(value: string): void;
        }
      | {
          type: 'slider';
          value: number;
          min: number;
          max: number;
          step: number;
          valueText?: string;
          onValueChange(value: number): void;
          onValueCommit(value: number): void;
        }
    ))
  | {
      type: 'icon';
      name: PluginIconName;
      size?: 16 | 18 | 20 | 24;
      /** 省略时作为装饰图标，不重复朗读相邻文字。 */
      label?: string;
    };
export interface SettingsControlHandle {
  /** 更新同一控件的完整配置，保留焦点和交互状态。 */
  update(control: SettingsControl): void;
  destroy(): void;
}
export interface SettingsControls {
  /** 支持的图标名称；旧宿主缺省。纯展示能力，无需额外授权。 */
  readonly icons?: readonly PluginIconName[];
  mount(container: HTMLElement, control: SettingsControl): SettingsControlHandle;
}
export interface SettingsPanelModule {
  mount(
    container: HTMLElement,
    context: SettingsPanelContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}

/** Full plugin page in the main application. Returning or disabling aborts signal and unmounts. */
export interface PluginPageContext extends SettingsPanelContext {
  connections?: import('./connections.d.ts').PageConnections;
}
export interface PluginPageModule {
  mount(
    container: HTMLElement,
    context: PluginPageContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}
