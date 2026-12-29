import type { ComputerApi } from './computer-use.ts';
import type { ConnectionApi } from './connections';
import type { ExternalAgentsApi } from './external-agents';
import type { ImageGenerationApi } from './image-generation';
import type { SearchSettingsApi } from './web-search';
import type { PluginManagementApi } from './plugin-management';
import type { CommandRuntimeApi } from './command-runtime';
import type { TerminalApi } from './terminal';
import type { BrowserApi } from './browser';
import type { SubagentApi } from './subagents';
import type { AskSettings } from './tools/ask';
import type { ModelPreferences } from './model-preferences';
import type { ModelAssistanceSettings, ModelAssistanceSettingsPatch } from './model-assistance';
import type { NextMessageSuggestionRequest } from './next-message-suggestion';
import type { DatabaseProgress } from './database';
import type { ChatApi } from './chat';
import type { TeamReadApi } from './team-read';
import type { TeamGroupApiRequest, TeamGroupChange, TeamGroupResult } from './team-group';
import type { SkillsApi } from './skills';
import type { SpeechApi } from './speech';
import type { ChooseAvatarResult, ChooseCoverResult, UserProfile } from './user-profile';
import type { AppearanceSettings } from './appearance';
import type { AppUpdateAction, AppUpdateSnapshot } from './app-updates';
import type { AnnouncementApi } from './announcements';
import type { InterfaceLanguage } from './interface-language';
import type {
  ChooseFirstLaunchAvatarResult,
  CompleteFirstLaunchInput,
  FirstLaunchSaveResult,
  FirstLaunchState,
} from './first-launch';
import type { CharacterApi } from './characters';
import type { CharacterLibraryApi } from './character-library';
import type { FilesApi } from './files';
import type { GitApi } from './git';
import type { PluginMarketApi } from './plugin-market';
import type { AutomationsApi } from './automations';
import type { LocalImagesApi } from './local-images';
import type { ImageAnnotationsApi } from './image-annotation';
import type { KnowledgeApi } from './knowledge-api';

export type StartupPhase = 'starting' | 'shell-ready' | 'failed' | 'quitting';

export interface StartupState {
  phase: StartupPhase;
  revision: number;
  database?: DatabaseProgress;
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

export interface WindowState {
  isMaximized: boolean;
  /** 原生窗口可见且未最小化；旧版宿主可能不提供。 */
  isVisible?: boolean;
}

export interface DesktopApi
  extends
    AnnouncementApi,
    ConnectionApi,
    ExternalAgentsApi,
    CommandRuntimeApi,
    TerminalApi,
    BrowserApi,
    ComputerApi,
    ChatApi,
    TeamReadApi,
    SearchSettingsApi,
    ImageGenerationApi,
    PluginManagementApi,
    SubagentApi,
    SpeechApi,
    CharacterApi,
    CharacterLibraryApi,
    PluginMarketApi,
    SkillsApi,
    FilesApi,
    LocalImagesApi,
    ImageAnnotationsApi,
    KnowledgeApi,
    GitApi,
    AutomationsApi {
  mcp: import('./mcp').McpApi;
  memory: import('./memory').MemoryApi;
  momentsRequest(
    input: import('./moments').MomentsRequest,
  ): Promise<import('./moments').MomentsState>;
  teamGroup(input: TeamGroupApiRequest): Promise<TeamGroupResult>;
  onTeamGroupChanged(listener: (value: TeamGroupChange) => void): () => void;
  exportMemory(): Promise<{ status: 'cancelled' } | { status: 'saved'; path: string }>;
  getUserProfile(): Promise<UserProfile>;
  saveUserProfile(profile: UserProfile): Promise<UserProfile>;
  getUserAvatar(): Promise<string | null>;
  chooseUserAvatar(): Promise<ChooseAvatarResult>;
  clearUserAvatar(): Promise<void>;
  /** 用户的 3:4 立绘封面（WebP data URL），游戏里当立绘显示。 */
  getUserCover(): Promise<string | null>;
  chooseUserCover(): Promise<ChooseCoverResult>;
  clearUserCover(): Promise<void>;
  getFirstLaunchState(): Promise<FirstLaunchState>;
  chooseFirstLaunchAvatar(): Promise<ChooseFirstLaunchAvatarResult>;
  completeFirstLaunch(
    input: CompleteFirstLaunchInput,
    deferHandoff?: boolean,
  ): Promise<FirstLaunchSaveResult>;
  skipFirstLaunch(): Promise<FirstLaunchSaveResult>;
  enterFirstLaunchWorkspace(): Promise<void>;
  getAskSettings(): Promise<AskSettings>;
  saveAskSettings(settings: AskSettings): Promise<AskSettings>;
  getModelPreferences(): Promise<ModelPreferences>;
  saveModelPreferences(settings: ModelPreferences): Promise<ModelPreferences>;
  getModelAssistanceSettings(): Promise<ModelAssistanceSettings>;
  saveModelAssistanceSettings(
    patch: ModelAssistanceSettingsPatch,
  ): Promise<ModelAssistanceSettings>;
  nextMessageSuggestion(input: NextMessageSuggestionRequest): Promise<string | null>;
  getAppearanceSettings(): Promise<AppearanceSettings>;
  saveAppearanceSettings(settings: AppearanceSettings): Promise<AppearanceSettings>;
  /** 按 origin 取一次站点 favicon，返回 data URL；不可用时为 null。 */
  getSiteIcon(url: string): Promise<string | null>;
  getAppInfo(): Promise<AppInfo>;
  getAppUpdateState(): Promise<AppUpdateSnapshot>;
  onAppUpdateStateChanged(listener: (state: AppUpdateSnapshot) => void): () => void;
  requestAppUpdate(action: AppUpdateAction): Promise<AppUpdateSnapshot>;
  getSystemLanguage(): Promise<InterfaceLanguage>;
  getStartupState(): Promise<StartupState>;
  onStartupStateChanged(listener: (state: StartupState) => void): () => void;
  getWindowState(): Promise<WindowState>;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<WindowState>;
  closeWindow(): Promise<void>;
  /** 打开或聚焦独立的游戏中心窗口；只接受主窗口调用。 */
  openGameCenter(): Promise<void>;
  /** 只在游戏中心窗口可用。 */
  gameCenterRequest(
    input: import('./game-center').GameCenterRequest,
  ): Promise<import('./game-center').GameCenterResponse>;
  onGameCenterEvent(listener: (event: import('./game-center').GameCenterEvent) => void): () => void;
  quitApp(): Promise<void>;
  onWindowStateChanged(listener: (state: WindowState) => void): () => void;
}
