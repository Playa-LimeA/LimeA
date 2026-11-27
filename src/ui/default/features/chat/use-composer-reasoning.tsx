import { useTranslation } from 'react-i18next';
import type { ChatModelOption, ModelSettingsView } from '../../../../shared/contracts/chat';
import {
  getDefaultReasoningLevel,
  getModelReasoningControls,
  isModelReasoningVisible,
} from '../../../../shared/models/model-reasoning';
import { ReasoningSlider } from './reasoning-slider';

export interface ComposerReasoningSelection {
  key: string;
  level: string;
}

interface ComposerReasoningOptions {
  modelSettings: ModelSettingsView;
  selectedModel: ChatModelOption | undefined;
  reasoningSelection?: ComposerReasoningSelection;
  sessionReasoningLevel: string | null;
  disabled: boolean;
  onReasoningSelectionChange: (selection: ComposerReasoningSelection) => void;
  triggerLabel?: string;
}

export function useComposerReasoning({
  modelSettings,
  selectedModel,
  reasoningSelection,
  sessionReasoningLevel,
  disabled,
  onReasoningSelectionChange,
  triggerLabel,
}: ComposerReasoningOptions) {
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
    reasoningSelection?.key === reasoningKey && reasoning.levels.includes(reasoningSelection.level)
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
      ? reasoning.toggle && reasoning.levels.length <= 2
        ? t('chat.reasoningToggle')
        : reasoning.defaultLevel
          ? t('chat.reasoningDefault', { level: reasoning.defaultLevel })
          : t('chat.reasoningCatalog', { level: getDefaultReasoningLevel(reasoning) ?? '—' })
      : t(`chat.reasoning_${reasoning.status}`);

  return {
    reasoningLevel,
    showReasoning,
    control: showReasoning && (
      <ReasoningSlider
        key={reasoningKey}
        {...(triggerLabel ? { triggerLabel } : {})}
        levels={reasoning.levels}
        value={reasoningLevel}
        disabled={!modelSettings.configured || disabled || reasoning.levels.length === 0}
        labelFor={reasoningLabel}
        hint={reasoningHint}
        onChange={(level) => onReasoningSelectionChange({ key: reasoningKey, level })}
      />
    ),
  };
}
