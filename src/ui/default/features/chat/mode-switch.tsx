import { SegmentedControl } from '@mantine/core';
import { BookOpen, BuildingComplex, MessageCircle, Monitor } from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';

import {
  MODE_CONFIG,
  isActiveConversationMode,
  type ConversationMode,
} from '../../../../shared/conversation-modes';
export type { ConversationMode } from '../../../../shared/conversation-modes';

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
              <ScrapbookIcon name="workspace" fallback={Monitor} {...iconProps} />
              <span className="cy-mode-switch__text">{t('chat.modeWork')}</span>
            </>
          ),
        },
        {
          value: 'chat',
          label: (
            <>
              <ScrapbookIcon name="chat-history" fallback={MessageCircle} {...iconProps} />
              <span className="cy-mode-switch__text">{t('chat.modeChat')}</span>
            </>
          ),
        },
        {
          value: 'learn',
          disabled: !MODE_CONFIG.learn.available,
          label: (
            <>
              <ScrapbookIcon name="knowledge" fallback={BookOpen} {...iconProps} />
              <span
                className="cy-mode-switch__text"
                title={MODE_CONFIG.learn.available ? undefined : t('chat.modeUnavailable')}
              >
                {MODE_CONFIG.learn.available
                  ? t('chat.modeLearn')
                  : `${t('chat.modeLearn')} · ${t('chat.modeUnavailable')}`}
              </span>
            </>
          ),
        },
        {
          value: 'group',
          label: (
            <>
              <ScrapbookIcon name="company" fallback={BuildingComplex} {...iconProps} />
              <span className="cy-mode-switch__text">{t('chat.modeGroup')}</span>
            </>
          ),
        },
      ]}
      name={`conversation-mode-${value}`}
      onChange={(mode) => {
        if (mode === 'group' || isActiveConversationMode(mode)) onChange(mode);
      }}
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
