import type { ConversationCommandId } from '../../../../shared/contracts/conversation-commands';
import { COMPOSER_COMMANDS } from './composer-command';
import './conversation-commands.css';
import { ComposerAttachmentStrip } from './composer-attachments';
import type { ComposerAttachments } from './use-composer-attachments';
import { KnowledgeMessageSender } from '../knowledge/knowledge-message-sender';
import type { MessageInputContext } from '../../../../shared/contracts/message-input-context';
import type { KnowledgeApi } from '../../../../shared/contracts/knowledge-api';
import type { ComposerHistoryValue } from './composer-history';
import type { SkillsApi } from '../../../../shared/contracts/skills';
import { composerDraftBlocks } from './composer-annotation';
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PluginCatalogContext } from '../../../../plugins/renderer/tool-presentation';
import type { ConversationMode } from '../../../../shared/contracts/conversation-mode';
import { composerPluginOptions } from './composer-plugins';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { ShieldCheck, ArrowUp } from 'lucide-react';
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
import { currentColorScheme, useThemeSnapshot } from '../../theme/use-theme';

export interface ComposerReasoningSelection {
  key: string;
  level: string;
}

interface ChatComposerProps {
  skillsServices: SkillsApi;
  skillsAllowed: boolean;
  pluginMode?: ConversationMode | undefined;
  command?: ConversationCommandId | undefined;
  commandSessionId?: string | null;
  commandUnconfirmed?: boolean;
  sideChatAllowed?: boolean;
  onSendCommand?: ((content: string, reasoningLevel?: string) => Promise<boolean>) | undefined;
  draftId: string;
  focusRequest?: string | undefined;
  onRestoreDraft(value: ComposerHistoryValue): void;
  inputContext?: MessageInputContext | undefined;
  knowledgeServices?: KnowledgeApi;
  onInputContextChange?: (context: MessageInputContext) => void;
  onRemoveInputContext?: () => void;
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
  /** 运行中发送进入会话队列；队列面板紧贴输入框上方。 */
  queueing?: boolean;
  queuePanel?: ReactNode;
  reasoningSelection: ComposerReasoningSelection;
  onReasoningSelectionChange: (selection: ComposerReasoningSelection) => void;
  /** 会话固化的思考档位活值；轮中切换模型后档位失效时由 levels 判定自然回退默认档位。 */
  sessionReasoningLevel?: string | null;
  centered?: boolean;
  /** 输入框附件草稿；未提供时不显示附件入口。 */
  attachments?: ComposerAttachments | undefined;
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
function resolveThemeColor(varName: string): string | undefined {
  if (typeof document === 'undefined' || !document.body) return undefined;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  if (!raw) return undefined;
  // 先把 var()/oklch 交给浏览器解析，再用 canvas 归一化成 hex。
  const probe = document.createElement('span');
  probe.style.color = raw;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx || !CSS.supports('color', resolved)) return undefined;
  ctx.fillStyle = resolved;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((value) => value!.toString(16).padStart(2, '0')).join('')}`;
}

// 解析失败时使用组件库自身的主题默认值，不维护另一套颜色表。
function buildComposerTheme() {
  const algorithm =
    currentColorScheme() === 'light' ? antdTheme.defaultAlgorithm : antdTheme.darkAlgorithm;
  const fallback = antdTheme.getDesignToken({ algorithm });
  return {
    algorithm,
    token: {
      colorPrimary: resolveThemeColor('--ui-antd-color-primary') ?? fallback.colorPrimary,
      colorText: resolveThemeColor('--ui-antd-color-text') ?? fallback.colorText,
      colorTextSecondary:
        resolveThemeColor('--ui-antd-color-text-secondary') ?? fallback.colorTextSecondary,
      colorBgBase: resolveThemeColor('--ui-antd-color-bg-base') ?? fallback.colorBgBase,
      colorBgContainer:
        resolveThemeColor('--ui-antd-color-bg-container') ?? fallback.colorBgContainer,
      colorBorderSecondary:
        resolveThemeColor('--ui-antd-color-border-secondary') ?? fallback.colorBorderSecondary,
      fontFamily: 'var(--font-ui)',
    },
  };
}

/**
 * Sender 与上下分层布局沿用 Cyrene 的 ChatComposer 实现，按 LimeA 的会话接口精简。
 * Cyrene 版权及许可见 LICENSES/Cyrene-LICENSE.txt 和 NOTICE。
 */
export function ChatComposer({
  skillsServices,
  skillsAllowed,
  pluginMode,
  draftId,
  command,
  commandSessionId,
  commandUnconfirmed = false,
  sideChatAllowed = false,
  onSendCommand,
  focusRequest,
  onRestoreDraft,
  inputContext,
  knowledgeServices,
  onInputContextChange,
  onRemoveInputContext,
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
  queueing = false,
  queuePanel,
  reasoningSelection,
  onReasoningSelectionChange,
  sessionReasoningLevel = null,
  centered = false,
  attachments,
  onSend,
  onStop,
  onOpenSettings,
  onSelectModel,
}: ChatComposerProps) {
  const { t } = useTranslation('shell');
  const themeSnapshot = useThemeSnapshot();
  const composerTheme = useMemo(buildComposerTheme, [themeSnapshot]);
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

  const catalog = useContext(PluginCatalogContext);
  const availableMode =
    modelSettings.configured && selectedModel?.supportsToolCalling ? pluginMode : undefined;
  const draftBlocks = useMemo(
    () => composerDraftBlocks(value, inputContext),
    [value, inputContext],
  );
  const pluginMentions = draftBlocks.filter((block) => block.kind === 'plugin');
  const pluginOptions = composerPluginOptions(catalog.plugins, availableMode);
  const missingPlugin = pluginMentions.find(
    (item) => !pluginOptions.some((option) => option.name === item.name),
  );
  const commandOptions = COMPOSER_COMMANDS.map((id) => ({
    id,
    label: t(`chat.conversationCommands.${id}`),
    description: t(`chat.conversationCommands.${id}Description`),
    disabled: !commandSessionId
      ? t('chat.conversationCommands.noSession')
      : inputContext
        ? t('chat.conversationCommands.knowledgeConflict')
        : id === 'side-chat' && pluginMentions.length
          ? t('chat.pluginMentions.sideChatUnavailable')
          : id === 'side-chat' && draftBlocks.some((block) => block.kind === 'skill')
            ? t('chat.skillMentions.sideChatUnavailable')
            : id === 'side-chat' && !sideChatAllowed
              ? t('chat.conversationCommands.modeUnavailable')
              : id === 'compact' && isRunning
                ? t('chat.conversationCommands.busy')
                : id === 'compact' && !modelSettings.configured
                  ? t('chat.setupPlaceholder')
                  : undefined,
  }));
  const crossTarget = command === 'branch' || command === 'side-chat';
  const commandBlocked = Boolean(
    command &&
    (commandOptions.find((option) => option.id === command)?.disabled ||
      (value.trim() && !modelSettings.configured)),
  );
  const senderLoading =
    isRunning && !crossTarget && !queueing && (!acceptingSteer || Boolean(inputContext));
  const enqueueing = isRunning && queueing && !command;
  const sendBlocked =
    commandUnconfirmed ||
    isSending ||
    isSelectingModel ||
    isChoosingWorkspace ||
    isSavingPermission ||
    (command ? commandBlocked : !modelSettings.configured || senderLoading);
  // Invalidate pending directory reads when the draft or its destination changes, including unmount.
  const draftRevision = useRef(0);
  useLayoutEffect(
    () => () => {
      draftRevision.current++;
    },
    [
      draftId,
      value,
      command,
      commandSessionId,
      availableMode,
      modelSettings,
      selectedWorkspace,
      workspaceSelection,
      inputContext,
      reasoningLevel,
      permissionMode,
      isRunning,
      acceptingSteer,
      queueing,
      sendBlocked,
    ],
  );
  const checkingRevision = useRef<number | null>(null);
  // 命令不携带附件；附件上传中时等待完成再发送。
  const attachable = Boolean(attachments) && !command;
  const hasAttachments = attachable && Boolean(attachments?.submission);
  const attachmentsBusy = attachable && Boolean(attachments?.uploading);
  const [dropping, setDropping] = useState(false);
  const submit = async (content: string) => {
    if (
      sendBlocked ||
      attachmentsBusy ||
      checkingRevision.current === draftRevision.current ||
      (!command && !content.trim() && !hasAttachments)
    )
      return;
    if (content.includes('](plugin://')) {
      const mentions = composerDraftBlocks(content, inputContext).filter(
        (block) => block.kind === 'plugin',
      );
      if (mentions.length) {
        if (command === 'side-chat' || !availableMode) return;
        const revision = draftRevision.current;
        checkingRevision.current = revision;
        try {
          const fresh = await catalog.refresh();
          if (!fresh || revision !== draftRevision.current) return;
          const options = composerPluginOptions(fresh, availableMode);
          if (mentions.some((item) => !options.some((option) => option.name === item.name))) return;
        } finally {
          if (checkingRevision.current === revision) checkingRevision.current = null;
        }
      }
    }
    const send = command ? onSendCommand : onSend;
    await send?.(content, showReasoning && reasoningLevel ? reasoningLevel : undefined);
  };

  return (
    <div className="chat-composer-area" data-centered={centered}>
      <ConfigProvider theme={composerTheme}>
        <div className={`cy-composer-stack${centered ? ' is-centered' : ' is-docked'}`}>
          {characterControl}
          <div
            className={`cy-composer-shell${dropping ? ' composer-drop-active' : ''}`}
            onDragOver={(event) => {
              if (!attachable || !event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              setDropping(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false);
            }}
            onDrop={(event) => {
              setDropping(false);
              if (!attachable || !event.dataTransfer.files.length) return;
              event.preventDefault();
              void attachments!.addFiles([...event.dataTransfer.files]);
            }}
            onPasteCapture={(event) => {
              // 只接管粘贴的文件（截图等）；普通文本粘贴交给输入框。
              const files = [...event.clipboardData.files];
              if (!attachable || !files.length) return;
              event.preventDefault();
              void attachments!.addFiles(files);
            }}
          >
            {queuePanel}
            {attachable && attachments && (
              <ComposerAttachmentStrip
                attachments={attachments}
                imageUnsupported={!selectedModel?.supportsVision}
              />
            )}
            <KnowledgeMessageSender
              onPickAttachment={attachable ? () => void attachments!.pick() : undefined}
              key={draftId}
              focusRequest={focusRequest}
              onRestoreDraft={onRestoreDraft}
              command={command}
              commandOptions={commandOptions}
              skillsServices={skillsServices}
              skillsAllowed={skillsAllowed}
              pluginMode={availableMode}
              task={
                inputContext && knowledgeServices && onInputContextChange && onRemoveInputContext
                  ? {
                      context: inputContext,
                      controls: {
                        services: knowledgeServices,
                        disabled: isSending,
                        onChange: onInputContextChange,
                        onRemove: onRemoveInputContext,
                      },
                    }
                  : undefined
              }
              autoSize={composerAutoSize}
              disabled={isSending || isSelectingModel || isChoosingWorkspace}
              loading={senderLoading}
              onCancel={() => {
                void onStop();
              }}
              onChange={onValueChange}
              onSubmit={(content) => {
                void submit(content);
              }}
              placeholder={
                command
                  ? t(`chat.conversationCommands.${command}Placeholder`)
                  : enqueueing
                    ? t('chat.queue.placeholder')
                    : acceptingSteer
                      ? t('subagents.steer')
                      : modelSettings.configured
                        ? t('chat.messagePlaceholder')
                        : t('chat.setupPlaceholder')
              }
              rootClassName="cy-composer"
              suffix={(_actionNode, { components }) => (
                <div className="cy-composer__actions">
                  {command ? (
                    <button
                      type="button"
                      className="conversation-command-send"
                      disabled={
                        commandBlocked ||
                        Boolean(missingPlugin) ||
                        commandUnconfirmed ||
                        isSending ||
                        isSelectingModel ||
                        isChoosingWorkspace
                      }
                      aria-label={t(`chat.conversationCommands.${command}Send`)}
                      title={t(`chat.conversationCommands.${command}Send`)}
                      onClick={() => void submit(value)}
                    >
                      <ArrowUp aria-hidden="true" className="size-icon-md" />
                    </button>
                  ) : (
                    (!isRunning ||
                      (enqueueing && (value.trim() || hasAttachments)) ||
                      (acceptingSteer && !inputContext && value.trim())) && (
                      <components.SendButton
                        disabled={
                          !modelSettings.configured ||
                          commandUnconfirmed ||
                          isSending ||
                          attachmentsBusy ||
                          Boolean(missingPlugin) ||
                          (!value.trim() && !hasAttachments)
                        }
                        className={isRunning ? 'cy-composer__steer-button' : ''}
                        aria-label={t(
                          enqueueing
                            ? 'chat.queue.enqueue'
                            : acceptingSteer
                              ? 'subagents.send'
                              : 'chat.send',
                        )}
                        title={t(
                          enqueueing
                            ? 'chat.queue.enqueue'
                            : acceptingSteer
                              ? 'subagents.send'
                              : 'chat.send',
                        )}
                      />
                    )
                  )}
                  {isRunning && (
                    <components.LoadingButton
                      // 等待子任务时 Sender 允许发送追加要求，但整轮仍可停止。
                      disabled={false}
                      aria-label={t(
                        command
                          ? 'chat.conversationCommands.stopMain'
                          : acceptingSteer
                            ? 'subagents.stopAll'
                            : 'chat.stop',
                      )}
                      title={t(
                        command
                          ? 'chat.conversationCommands.stopMain'
                          : acceptingSteer
                            ? 'subagents.stopAll'
                            : 'chat.stop',
                      )}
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
            {missingPlugin && (
              <p className="conversation-command-feedback" role="status">
                {t('chat.pluginMentions.unavailable', { name: missingPlugin.label })}{' '}
                <button type="button" onClick={() => void catalog.refresh()}>
                  {t('chat.pluginMentions.refresh')}
                </button>
              </p>
            )}
            {commandBlocked && (
              <p className="conversation-command-feedback" role="status">
                {commandOptions.find((option) => option.id === command)?.disabled ??
                  t('chat.setupPlaceholder')}
              </p>
            )}
          </div>
        </div>
      </ConfigProvider>
    </div>
  );
}
