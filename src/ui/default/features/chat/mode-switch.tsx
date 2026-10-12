import { SegmentedControl } from '@mantine/core';
import { BookOpen, Code, MessageCircle, Monitor, PencilSparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export type ConversationMode = 'work' | 'chat' | 'code' | 'learn' | 'craft';

interface ModeSwitchProps {
  value: ConversationMode;
  onChange: (mode: ConversationMode) => void;
}

const iconProps = {
  className: 'cy-mode-switch__icon',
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
        {
          value: 'work',
          label: (
            <>
              <Monitor {...iconProps} />
              <span className="cy-mode-switch__text">{t('chat.modeWork')}</span>
            </>
          ),
        },
        {
          value: 'chat',
          label: (
            <>
              <MessageCircle {...iconProps} />
              <span className="cy-mode-switch__text">{t('chat.modeChat')}</span>
            </>
          ),
        },
        {
          value: 'code',
          label: (
            <>
              <Code {...iconProps} />
              <span className="cy-mode-switch__text">{t('chat.modeCode')}</span>
            </>
          ),
        },
        {
          value: 'learn',
          label: (
            <>
              <BookOpen {...iconProps} />
              <span className="cy-mode-switch__text">{t('chat.modeLearn')}</span>
            </>
          ),
        },
        {
          value: 'craft',
          label: (
            <>
              <PencilSparkles {...iconProps} />
              <span className="cy-mode-switch__text">{t('chat.modeCraft')}</span>
            </>
          ),
        },
      ]}
      name="conversation-mode"
      onChange={(mode) => onChange(mode as ConversationMode)}
      title={t('chat.modePlaceholder')}
      value={value}
      vars={() => ({
        root: {
          '--sc-radius': 'var(--ui-mode-radius)',
          '--sc-padding': '0 var(--ui-mode-padding-inline)',
          '--sc-font-size': 'var(--ui-mode-font-size)',
          '--sc-color': 'var(--ui-mode-selected-background)',
          '--sc-label-color': 'var(--ui-mode-selected-foreground)',
          '--sc-shadow': 'none',
          '--sc-transition-duration': 'var(--ui-mode-transition-duration)',
          '--sc-transition-timing-function': 'var(--ui-mode-transition-ease)',
        },
      })}
      withItemsBorders={false}
    />
  );
}
