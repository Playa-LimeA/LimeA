import { Sender } from '@ant-design/x';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { Brain, Plus, ScanLine, ShieldCheck } from 'lucide-react';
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
  getModelReasoningControls,
  isModelReasoningVisible,
} from '../../../../shared/models/model-reasoning';
import { Select } from '../../components/ui/select';
import { ModelProfileSelector } from './model-profile-selector';

export interface ComposerReasoningSelection {
  key: string;
  level: string;
}

interface ChatComposerProps {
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
  reasoningSelection: ComposerReasoningSelection;
  onReasoningSelectionChange: (selection: ComposerReasoningSelection) => void;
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

const composerTheme = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    colorPrimary: '#7868e6',
    colorText: '#f0f0f0',
    colorTextSecondary: '#b4b4b4',
    colorBgBase: '#1b1b1b',
    colorBgContainer: '#242424',
    colorBorderSecondary: '#3c3c3c',
    fontFamily: 'var(--font-ui)',
  },
};

/**
 * Sender 与上下分层布局沿用 Cyrene 的 ChatComposer 实现，按 LimeA 的会话接口精简。
 * Cyrene 版权及许可见 LICENSES/Cyrene-LICENSE.txt 和 NOTICE。
 */
export function ChatComposer({
  modelSettings,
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
  reasoningSelection,
  onReasoningSelectionChange,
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
  // 档案/模型/协议/映射变化即失效，不能把上个模型的档位带入新请求。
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
  const reasoningLevel =
    reasoningSelection.key === reasoningKey &&
    ((!reasoning.toggle && reasoningSelection.level === '__auto__') ||
      reasoning.levels.includes(reasoningSelection.level))
      ? reasoningSelection.level
      : reasoning.toggle
        ? reasoning.defaultLevel!
        : '__auto__';
  const reasoningLabel = (level: string) =>
    t('chat.reasoningValue', {
      level:
        level === '__auto__'
          ? t('chat.reasoningAuto')
          : level === 'none' || level === 'off'
            ? t('chat.reasoningOff')
            : level === 'on'
              ? t('chat.reasoningOn')
              : level,
    });
  const reasoningHint =
    reasoning.status === 'ready'
      ? reasoning.toggle
        ? t('chat.reasoningToggle')
        : reasoning.defaultLevel
          ? t('chat.reasoningDefault', { level: reasoning.defaultLevel })
          : t('chat.reasoningCatalog')
      : t(`chat.reasoning_${reasoning.status}`);
  const placeholderTitle = t('chat.comingSoon');

  const submit = async (content: string) => {
    if (
      !content.trim() ||
      !modelSettings.configured ||
      isSending ||
      isRunning ||
      isSelectingModel ||
      isChoosingWorkspace ||
      isSavingPermission
    )
      return;
    await onSend(
      content,
      !showReasoning || reasoningLevel === '__auto__' ? undefined : reasoningLevel,
    );
  };

  return (
    <div className="chat-composer-area" data-centered={centered}>
      <ConfigProvider theme={composerTheme}>
        <div className={`cy-composer-stack${centered ? ' is-centered' : ' is-docked'}`}>
          <div className="cy-composer-shell">
            <Sender
              autoSize={composerAutoSize}
              disabled={
                !modelSettings.configured || isSending || isSelectingModel || isChoosingWorkspace
              }
              loading={isRunning}
              onCancel={() => {
                void onStop();
              }}
              onChange={onValueChange}
              onSubmit={(content) => {
                void submit(content);
              }}
              placeholder={
                modelSettings.configured ? t('chat.messagePlaceholder') : t('chat.setupPlaceholder')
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
              readOnly={isRunning}
              rootClassName="cy-composer"
              suffix={(_actionNode, { components }) =>
                isRunning ? (
                  <components.LoadingButton aria-label={t('chat.stop')} title={t('chat.stop')} />
                ) : (
                  <components.SendButton aria-label={t('chat.send')} title={t('chat.send')} />
                )
              }
              value={value}
            />

            <div aria-label={t('chat.composerTools')} className="cy-composer__footer" role="group">
              {!workspaceBound && (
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
                  disabled={isSending || isRunning || isSavingPermission}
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
                disabled={isSelectingModel || isSending || isRunning}
                onSelect={onSelectModel}
                onOpenSettings={onOpenSettings}
                settings={modelSettings}
                vendors={vendors}
              />

              <span aria-hidden="true" className="cy-composer__footer-spacer" />

              {showReasoning && (
                <div className="chat-composer-select chat-composer-reasoning-select cy-composer__thinking">
                  <Select
                    aria-label={`${t('chat.reasoningStrength')}: ${reasoningLabel(reasoningLevel)}`}
                    className="chat-composer-select-trigger"
                    icon={<Brain aria-hidden="true" className="size-icon-md" />}
                    disabled={
                      !modelSettings.configured ||
                      isSelectingModel ||
                      isSending ||
                      isRunning ||
                      reasoning.levels.length === 0
                    }
                    options={(reasoning.toggle
                      ? reasoning.levels
                      : ['__auto__', ...reasoning.levels]
                    ).map((level) => ({
                      value: level,
                      label: reasoningLabel(level),
                    }))}
                    value={reasoningLevel}
                    title={`${reasoningLabel(reasoningLevel)} · ${reasoningHint}`}
                    onValueChange={(level) =>
                      onReasoningSelectionChange({ key: reasoningKey, level })
                    }
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </ConfigProvider>
    </div>
  );
}
