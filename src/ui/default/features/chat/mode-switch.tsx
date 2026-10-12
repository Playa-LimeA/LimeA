import { SegmentedControl } from '@mantine/core';
import { BookOpen, FolderCode, MessageCircle, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export type ConversationMode = 'work' | 'chat' | 'code' | 'learn';

interface ModeSwitchProps {
  value: ConversationMode;
  onChange: (mode: ConversationMode) => void;
}

const iconProps = {
  className: 'size-icon-md',
  strokeWidth: 1.8,
  'aria-hidden': true as const,
  focusable: false as const,
};

/** Adapted from Cyrene-Agent's ModeSwitch, with LimeA localization and theme tokens. */
export function ModeSwitch({ value, onChange }: ModeSwitchProps) {
  const { t } = useTranslation('shell');

  return (
    <SegmentedControl
      aria-label={t('chat.modeSwitchLabel')}
      classNames={{
        root: 'cy-mode-switch',
        control: 'cy-mode-switch__control',
        input: 'cy-mode-switch__input',
        label: 'cy-mode-switch__label',
        indicator: 'cy-mode-switch__indicator',
        innerLabel: 'cy-mode-switch__content',
      }}
      data={[
        { value: 'work', label: <><Monitor {...iconProps} /><span>{t('chat.modeWork')}</span></> },
        { value: 'chat', label: <><MessageCircle {...iconProps} /><span>{t('chat.modeChat')}</span></> },
        { value: 'code', label: <><FolderCode {...iconProps} /><span>{t('chat.modeCode')}</span></> },
        { value: 'learn', label: <><BookOpen {...iconProps} /><span>{t('chat.modeLearn')}</span></> },
      ]}
      name="conversation-mode"
      onChange={(mode) => onChange(mode as ConversationMode)}
      radius="md"
      size="sm"
      title={t('chat.modePlaceholder')}
      transitionDuration={180}
      value={value}
      withItemsBorders={false}
    />
  );
}
