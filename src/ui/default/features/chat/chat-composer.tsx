import { Sender } from '@ant-design/x';
import type { ReactNode } from 'react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { Plus, ScanLine, ShieldCheck } from 'lucide-react';
import type {
  PermissionMode,
  Workspace,
  WorkspaceSelection,
} from '../../../../shared/contracts/workspaces';
import { WorkspaceSelector } from './workspace-selector';
import { useTranslation } from 'react-i18next';
import type {
  ChatModelOption,
  ModelServiceVendor,
  ModelSettingsView,
} from '../../../../shared/contracts/chat';
import {
  getDefaultReasoningLevel,
  getModelReasoningControls,
  isModelReasoningVisible,
} from '../../../../shared/models/model-reasoning';
import { Select } from '../../components/ui/select';
import { ModelProfileSelector } from './model-profile-selector';
import { ReasoningSlider } from './reasoning-slider';

export interface ComposerReasoningSelection {
  key: string;
  level: string;
}

interface ChatComposerProps {
  showWorkspaceSelector?: boolean;
  characterControl?: ReactNode;
  contextUsage?: ReactNode;
  modelSettings: ModelSettingsView;
  workspaceBound: boolean;
  workspaceSelection: WorkspaceSelection | null;
  selectedWorkspace: Workspace | null;
  onSelectWorkspace: (id: string) => Promise<void>;
  onRefreshWorkspaces: () => Promise<unknown>;
  permissionMode: PermissionMode;
  isSavingPermission: boolean;
  onPermissionChange: (mode: PermissionMode) => Promise<void>;
  value: string;
  onValueChange: (value: string) => void;
  isChoosingWorkspace: boolean;
  onChooseWorkspace: () => Promise<void>;
  selectedModel: ChatModelOption | undefined;
  vendors: ModelServiceVendor[];
  isSelectingModel: boolean;
  isSending: boolean;
  isRunning: boolean;
  acceptingSteer?: boolean;
  reasoningSelection: ComposerReasoningSelection;
  onReasoningSelectionChange: (selection: ComposerReasoningSelection) => void;
  /** 会话固化的思考档位活值；轮中切换模型后档位失效时由 levels 判定自然回退默认档位。 */
  sessionReasoningLevel?: string | null;
  centered?: boolean;
  onSend: (content: string, reasoningLevel?: string) => Promise<boolean>;
  onStop: () => Promise<void>;
  onOpenSettings: () => void;
  onSelectModel: (profileId: string, offeringId?: string) => Promise<void>;
}

// 浏览器原生内容高度避免每次分栏宽度变化都用隐藏输入框测量并多次更新状态。
const composerAutoSize =
  typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')
    ? false
    : { minRows: 3, maxRows: 7 };

// antd 只认 hex/rgb 这类真实颜色来推导派生色板（FastColor 不解析 oklch/var()），
// 因此首次渲染时把 tokens.css 的 --ui-antd-* 解析成 sRGB hex 再交给 antd。
// 颜色来源仍集中在 tokens.css，浅色主题覆盖语义 token 即可同步。
function resolveThemeColor(varName: string): string | null {
  if (typeof document === 'undefined' || !document.body) return null;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  if (!raw) return null;
  // 先把 var()/oklch 交给浏览器解析，再用 canvas 归一化成 hex。
  const probe = document.createElement('span');
  probe.style.color = raw;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // 哨兵值：canvas 解析失败时会保留上一次的 fillStyle，用它判定失败。
  ctx.fillStyle = '#010203';
  ctx.fillStyle = resolved;
  const hex = ctx.fillStyle;
  if (hex === '#010203' || typeof hex !== 'string' || !hex.startsWith('#')) return null;
  return hex;
}

// 解析失败（如无 DOM 的测试环境）时退回旧值，行为保持一致。
function buildComposerTheme() {
  return {
    algorithm: antdTheme.darkAlgorithm,
    token: {
      colorPrimary: resolveThemeColor('--ui-antd-color-primary') ?? '#7868e6',
      colorText: resolveThemeColor('--ui-antd-color-text') ?? '#f0f0f0',
      colorTextSecondary: resolveThemeColor('--ui-antd-color-text-secondary') ?? '#b4b4b4',
      colorBgBase: resolveThemeColor('--ui-antd-color-bg-base') ?? '#1b1b1b',
      colorBgContainer: resolveThemeColor('--ui-antd-color-bg-container') ?? '#242424',
      colorBorderSecondary: resolveThemeColor('--ui-antd-color-border-secondary') ?? '#3c3c3c',
      fontFamily: 'var(--font-ui)',
    },
  };
}

// 缓存以上次构建时的主色为 key：主题色切换后 --ui-antd-color-primary 跟随变化，
// 下次取主题时检测到 key 不同就重建，让 antd 派生色板跟上新主色。
let cachedComposerTheme: ReturnType<typeof buildComposerTheme> | undefined;
let cachedComposerThemeKey: string | undefined;

function getComposerTheme() {
  const key = resolveThemeColor('--ui-antd-color-primary') ?? '';
  if (!cachedComposerTheme || cachedComposerThemeKey !== key) {
    cachedComposerTheme = buildComposerTheme();
    cachedComposerThemeKey = key;
  }
  return cachedComposerTheme;
}

/**
 * Sender 与上下分层布局沿用 Cyrene 的 ChatComposer 实现，按 LimeA 的会话接口精简。
 * Cyrene 版权及许可见 LICENSES/Cyrene-LICENSE.txt 和 NOTICE。
 */
export function ChatComposer({
  characterControl,
  contextUsage,
  modelSettings,
  showWorkspaceSelector = true,
  workspaceBound,
  workspaceSelection,
  selectedWorkspace,
  onSelectWorkspace,
  onRefreshWorkspaces,
  permissionMode,
  isSavingPermission,
  onPermissionChange,
  value,
  onValueChange,
  isChoosingWorkspace,
  onChooseWorkspace,
  selectedModel,
  vendors,
  isSelectingModel,
  isSending,
  isRunning,
  acceptingSteer = false,
  reasoningSelection,
  onReasoningSelectionChange,
  sessionReasoningLevel = null,
  centered = false,
  onSend,
  onStop,
  onOpenSettings,
  onSelectModel,
}: ChatComposerProps) {
  const { t } = useTranslation('shell');
  const activeProfile = modelSettings.profiles.find(
    (profile) => profile.profileId === modelSettings.activeProfileId,
  );
  const override = activeProfile?.models.find(
    (model) => model.offeringId === selectedModel?.offeringId,
  )?.metadata?.reasoning;
  const reasoning = getModelReasoningControls(
    selectedModel,
    activeProfile?.protocol ?? 'chat-completions',
    override,
    activeProfile?.baseURL,
  );
  // 档案/模型/协议/映射变化使临时选择失效；会话档位另按新模型支持范围复用。
  const reasoningKey = JSON.stringify([
    activeProfile?.profileId,
    selectedModel?.offeringId,
    activeProfile?.protocol,
    activeProfile?.baseURL,
    override,
    reasoning.levels,
    reasoning.defaultLevel,
    selectedModel?.reasoningToggles,
  ]);
  const showReasoning =
    modelSettings.configured && isModelReasoningVisible(selectedModel, reasoning);
  // 显示优先级：当前模型下的用户选择 > 会话活值 > 模型默认；档位不在新模型列表内即回退。
  const reasoningLevel =
    reasoningSelection.key === reasoningKey && reasoning.levels.includes(reasoningSelection.level)
      ? reasoningSelection.level
      : sessionReasoningLevel && reasoning.levels.includes(sessionReasoningLevel)
        ? sessionReasoningLevel
        : (getDefaultReasoningLevel(reasoning) ?? '');
  const reasoningLabel = (level: string) =>
    t('chat.reasoningValue', {
      level:
        level === 'none' || level === 'off'
          ? t('chat.reasoningOff')
          : level === 'on'
            ? t('chat.reasoningOn')
            : level || '—',
    });
  const reasoningHint =
    reasoning.status === 'ready'
      ? reasoning.toggle
        ? t('chat.reasoningToggle')
        : reasoning.defaultLevel
          ? t('chat.reasoningDefault', { level: reasoning.defaultLevel })
          : t('chat.reasoningCatalog', { level: getDefaultReasoningLevel(reasoning) ?? '—' })
      : t(`chat.reasoning_${reasoning.status}`);
  const placeholderTitle = t('chat.comingSoon');

  const submit = async (content: string) => {
    if (
      !content.trim() ||
      !modelSettings.configured ||
      isSending ||
      (isRunning && !acceptingSteer) ||
      isSelectingModel ||
      isChoosingWorkspace ||
      isSavingPermission
    )
      return;
    await onSend(content, showReasoning && reasoningLevel ? reasoningLevel : undefined);
  };

  return (
    <div className="chat-composer-area" data-centered={centered}>
      <ConfigProvider theme={getComposerTheme()}>
        <div className={`cy-composer-stack${centered ? ' is-centered' : ' is-docked'}`}>
          {characterControl}
          <div className="cy-composer-shell">
            <Sender
              autoSize={composerAutoSize}
              disabled={
                !modelSettings.configured || isSending || isSelectingModel || isChoosingWorkspace
              }
              loading={isRunning && !acceptingSteer}
              onCancel={() => {
                void onStop();
              }}
              onChange={onValueChange}
              onSubmit={(content) => {
                void submit(content);
              }}
              placeholder={
                acceptingSteer
                  ? t('subagents.steer')
                  : modelSettings.configured
                    ? t('chat.messagePlaceholder')
                    : t('chat.setupPlaceholder')
              }
              prefix={
                <div className="cy-composer__prefix-actions">
                  <button
                    aria-label={t('chat.attachmentsPlaceholder')}
                    className="cy-composer__icon-button"
                    disabled
                    title={placeholderTitle}
                    type="button"
                  >
                    <Plus aria-hidden="true" className="size-icon-lg" />
                  </button>
                  <button
                    aria-label={t('chat.screenshotPlaceholder')}
                    className="cy-composer__icon-button"
                    disabled
                    title={placeholderTitle}
                    type="button"
                  >
                    <ScanLine aria-hidden="true" className="size-icon-lg" />
                  </button>
                </div>
              }
              readOnly={isRunning && !acceptingSteer}
              rootClassName="cy-composer"
              suffix={(_actionNode, { components }) => (
                <div className="cy-composer__actions">
                  {(!isRunning || (acceptingSteer && value.trim())) && (
                    <components.SendButton
                      className={isRunning ? 'cy-composer__steer-button' : ''}
                      aria-label={t(acceptingSteer ? 'subagents.send' : 'chat.send')}
                      title={t(acceptingSteer ? 'subagents.send' : 'chat.send')}
                    />
                  )}
                  {isRunning && (
                    <components.LoadingButton
                      // 等待子任务时 Sender 允许发送追加要求，但整轮仍可停止。
                      disabled={false}
                      aria-label={t(acceptingSteer ? 'subagents.stopAll' : 'chat.stop')}
                      title={t(acceptingSteer ? 'subagents.stopAll' : 'chat.stop')}
                    />
                  )}
                </div>
              )}
              value={value}
            />

            <div aria-label={t('chat.composerTools')} className="cy-composer__footer" role="group">
              {showWorkspaceSelector && !workspaceBound && (
                <WorkspaceSelector
                  selection={workspaceSelection}
                  selected={selectedWorkspace}
                  disabled={isSending || isRunning || isChoosingWorkspace}
                  onChoose={onChooseWorkspace}
                  onSelect={onSelectWorkspace}
                  onRefresh={onRefreshWorkspaces}
                />
              )}
              <div className="chat-composer-select" data-permission-mode={permissionMode}>
                <Select
                  aria-label={`${t('chat.permissionPlaceholder')}: ${t(`chat.permission_${permissionMode}`)}`}
                  className="chat-composer-select-trigger"
                  contentClassName="chat-permission-select-content"
                  value={permissionMode}
                  disabled={isSending || isSavingPermission}
                  icon={<ShieldCheck aria-hidden="true" className="size-icon-md" />}
                  options={(['request', 'auto', 'full'] as const).map((mode) => ({
                    value: mode,
                    label: t(`chat.permission_${mode}`),
                    description: t(`chat.permissionHint_${mode}`),
                    ...(mode === 'full' ? { className: 'ui-select-item-full-access' } : {}),
                  }))}
                  title={`${t(`chat.permission_${permissionMode}`)} · ${t(`chat.permissionHint_${permissionMode}`)}`}
                  onValueChange={(mode) => void onPermissionChange(mode)}
                />
              </div>

              <ModelProfileSelector
                disabled={isSelectingModel || isSending}
                onSelect={onSelectModel}
                onOpenSettings={onOpenSettings}
                settings={modelSettings}
                vendors={vendors}
              />

              <span aria-hidden="true" className="cy-composer__footer-spacer" />

              {contextUsage}

              {showReasoning && (
                <ReasoningSlider
                  key={reasoningKey}
                  levels={reasoning.levels}
                  value={reasoningLevel}
                  disabled={
                    !modelSettings.configured ||
                    isSelectingModel ||
                    isSending ||
                    reasoning.levels.length === 0
                  }
                  labelFor={reasoningLabel}
                  hint={reasoningHint}
                  onChange={(level) => onReasoningSelectionChange({ key: reasoningKey, level })}
                />
              )}
            </div>
          </div>
        </div>
      </ConfigProvider>
    </div>
  );
}
