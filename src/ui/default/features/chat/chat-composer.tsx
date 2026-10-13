import { useState } from 'react';
import { Sender } from '@ant-design/x';
import { ConfigProvider, theme as antdTheme } from 'antd';
import {
  BrainCircuit,
  Bot,
  FolderOpen,
  Plus,
  ScanLine,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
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
  workspaceRoot: string | null;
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
  onConfigureModel: () => void;
  onSelectModel: (profileId: string, offeringId?: string) => Promise<void>;
}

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
  workspaceRoot,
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
  onConfigureModel,
  onSelectModel,
}: ChatComposerProps) {
  const { t } = useTranslation('shell');
  const [value, setValue] = useState('');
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
  const modelLabel = modelSettings.configured
    ? selectedModel
      ? `${selectedModel.providerName} / ${selectedModel.modelName}`
      : t('chat.modelOfferingUnavailable')
    : t('chat.configureModel');

  const submit = async (content: string) => {
    if (
      !content.trim() ||
      !modelSettings.configured ||
      isSending ||
      isRunning ||
      isSelectingModel ||
      isChoosingWorkspace
    )
      return;
    setValue('');
    if (
      !(await onSend(
        content,
        !showReasoning || reasoningLevel === '__auto__' ? undefined : reasoningLevel,
      ))
    )
      setValue(content);
  };

  return (
    <div className="chat-composer-area" data-centered={centered}>
      <ConfigProvider theme={composerTheme}>
        <div className={`cy-composer-stack${centered ? ' is-centered' : ' is-docked'}`}>
          <div className="cy-composer-shell">
            <Sender
              autoSize={{ minRows: 3, maxRows: 7 }}
              disabled={
                !modelSettings.configured || isSending || isSelectingModel || isChoosingWorkspace
              }
              loading={isRunning}
              onCancel={() => {
                void onStop();
              }}
              onChange={setValue}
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
              <button
                aria-label={t('chat.workspacePlaceholder')}
                className="cy-composer__footer-button chat-workspace-button"
                disabled={isSending || isRunning || isChoosingWorkspace}
                onClick={() => {
                  void onChooseWorkspace();
                }}
                title={workspaceRoot ?? t('chat.selectWorkspace')}
                type="button"
              >
                <FolderOpen aria-hidden="true" />
                <span className="cy-composer__footer-button-label">
                  {workspaceRoot
                    ? workspaceRoot.split(/[\\/]/).filter(Boolean).at(-1) || workspaceRoot
                    : t('chat.workspacePlaceholder')}
                </span>
                <small>
                  {isChoosingWorkspace
                    ? t('chat.choosingWorkspace')
                    : workspaceRoot
                      ? 'Read'
                      : t('chat.selectWorkspace')}
                </small>
              </button>
              <button
                aria-label={t('chat.permissionPlaceholder')}
                className="cy-composer__footer-button cy-composer__footer-button--placeholder"
                disabled
                title={placeholderTitle}
                type="button"
              >
                <ShieldCheck aria-hidden="true" />
                <span className="cy-composer__footer-button-label">
                  {t('chat.permissionPlaceholder')}
                </span>
                <small>{t('chat.notConnected')}</small>
              </button>

              {modelSettings.profiles.length > 0 && (
                <ModelProfileSelector
                  disabled={isSelectingModel || isSending || isRunning}
                  onSelect={onSelectModel}
                  settings={modelSettings}
                  vendors={vendors}
                />
              )}

              <button
                aria-label={t('chat.configureModel')}
                className={`cy-composer__footer-button chat-composer-model-button${modelSettings.profiles.length > 0 ? ' chat-composer-model-button--icon' : ''}`}
                onClick={onConfigureModel}
                title={modelLabel}
                type="button"
              >
                {modelSettings.profiles.length === 0 && (
                  <>
                    <Bot aria-hidden="true" />
                    <span className="cy-composer__footer-button-label chat-composer-model-label">
                      {modelLabel}
                    </span>
                  </>
                )}
                <Settings2 aria-hidden="true" className="chat-composer-model-settings" />
              </button>

              <span aria-hidden="true" className="cy-composer__footer-spacer" />

              {showReasoning && (
                <div className="chat-composer-select chat-composer-reasoning-select cy-composer__thinking">
                  <BrainCircuit aria-hidden="true" className="size-icon-md" />
                  <Select
                    aria-label={t('chat.reasoningStrength')}
                    className="chat-composer-select-trigger"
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
                    title={reasoningHint}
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
