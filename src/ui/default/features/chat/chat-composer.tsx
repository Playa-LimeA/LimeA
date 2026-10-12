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
import { ModelProfileSelector } from './model-profile-selector';

interface ChatComposerProps {
  modelSettings: ModelSettingsView;
  selectedModel: ChatModelOption | undefined;
  vendors: ModelServiceVendor[];
  isSelectingModel: boolean;
  isSending: boolean;
  isRunning: boolean;
  centered?: boolean;
  onSend: (content: string) => Promise<boolean>;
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
  selectedModel,
  vendors,
  isSelectingModel,
  isSending,
  isRunning,
  centered = false,
  onSend,
  onStop,
  onConfigureModel,
  onSelectModel,
}: ChatComposerProps) {
  const { t } = useTranslation('shell');
  const [value, setValue] = useState('');
  const placeholderTitle = t('chat.comingSoon');
  const modelLabel = modelSettings.configured
    ? selectedModel
      ? `${selectedModel.providerName} / ${selectedModel.modelName}`
      : t('chat.modelOfferingUnavailable')
    : t('chat.configureModel');

  const submit = async (content: string) => {
    if (!content.trim() || !modelSettings.configured || isSending || isRunning || isSelectingModel)
      return;
    setValue('');
    if (!(await onSend(content))) setValue(content);
  };

  return (
    <div className="chat-composer-area" data-centered={centered}>
      <ConfigProvider theme={composerTheme}>
        <div className={`cy-composer-stack${centered ? ' is-centered' : ' is-docked'}`}>
          <div className="cy-composer-shell">
            <Sender
              autoSize={{ minRows: 3, maxRows: 7 }}
              disabled={!modelSettings.configured || isSending || isSelectingModel}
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
                className="cy-composer__footer-button cy-composer__footer-button--placeholder"
                disabled
                title={placeholderTitle}
                type="button"
              >
                <FolderOpen aria-hidden="true" />
                <span className="cy-composer__footer-button-label">
                  {t('chat.workspacePlaceholder')}
                </span>
                <small>{t('chat.notConnected')}</small>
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

              <span
                aria-disabled="true"
                className="cy-composer__footer-button cy-composer__footer-button--placeholder cy-composer__thinking"
                title={placeholderTitle}
              >
                <BrainCircuit aria-hidden="true" />
                <span className="cy-composer__footer-button-label">{t('chat.thinkingAuto')}</span>
                <small>{t('chat.notConnected')}</small>
              </span>
            </div>
          </div>
        </div>
      </ConfigProvider>
    </div>
  );
}
