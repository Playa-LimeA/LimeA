import {
  ArrowLeft,
  AudioLines,
  BarChart3,
  Blocks,
  BookOpenText,
  Bot,
  Box,
  Brain,
  Cable,
  Earth,
  Globe,
  Languages,
  Mail,
  Monitor,
  Palette,
  Settings,
  Settings2,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Speech,
  Terminal,
  ToggleLeft,
  UserRound,
  UserRoundGroup,
  Webhook,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import modelContextProtocol from '../../assets/model-vendors/model-context-protocol.svg?url';

type SettingsNavItem = {
  label: string;
  icon?: LucideIcon;
  iconSrc?: string;
  active?: boolean;
};

export function SettingsSidebar({ onBack, isSaving }: { onBack: () => void; isSaving: boolean }) {
  const { t, i18n } = useTranslation('shell');
  const language = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const groups: { label: string; items: SettingsNavItem[] }[] = [
    {
      label: t('settings.basicGroup'),
      items: [
        { label: t('settings.general'), icon: SlidersHorizontal },
        { label: t('settings.appearance'), icon: Palette },
        { label: t('chat.modelSettings'), icon: Box, active: true },
        { label: t('settings.roleManagement'), icon: UserRoundGroup },
        { label: t('settings.preferences'), icon: Settings2 },
      ],
    },
    {
      label: t('settings.agentGroup'),
      items: [
        { label: t('settings.memory'), icon: Brain },
        { label: t('chat.subagentTab'), icon: Bot },
        { label: t('settings.plugins'), icon: Blocks },
        { label: t('settings.mcp'), iconSrc: modelContextProtocol },
        { label: t('settings.skills'), icon: Sparkles },
        { label: t('settings.commands'), icon: Terminal },
        { label: t('settings.hooks'), icon: Webhook },
        { label: t('settings.browserControl'), icon: Globe },
        { label: t('settings.computerControl'), icon: Monitor },
        { label: t('settings.toolToggles'), icon: ToggleLeft },
        { label: t('settings.knowledgeBase'), icon: BookOpenText },
        { label: t('settings.serviceConfiguration'), icon: Earth },
      ],
    },
    {
      label: t('settings.channelGroup'),
      items: [
        { label: t('settings.phoneChannel'), icon: Smartphone },
        { label: t('settings.connectPhone'), icon: Cable },
        { label: t('settings.email'), icon: Mail },
      ],
    },
    {
      label: t('settings.voiceGroup'),
      items: [
        { label: t('settings.speechSynthesis'), icon: AudioLines },
        { label: t('settings.speechRecognition'), icon: Speech },
      ],
    },
    { label: t('settings.dataGroup'), items: [{ label: t('settings.usage'), icon: BarChart3 }] },
  ];

  return (
    <aside aria-label={t('settings.navigation')} className="settings-sidebar">
      <Button
        className="settings-back"
        disabled={isSaving}
        onClick={onBack}
        size="sm"
        variant="ghost"
      >
        <ArrowLeft aria-hidden="true" className="size-icon-md" />
        {t('settings.backToWorkspace')}
      </Button>
      <nav aria-label={t('settings.title')} className="settings-navigation">
        {groups.map((group) => (
          <div className="settings-nav-group" key={group.label}>
            <div className="settings-nav-label">{group.label}</div>
            {group.items.map((item) => (
              <Button
                aria-current={item.active ? 'page' : undefined}
                className="settings-nav-item"
                disabled={!item.active}
                key={item.label}
                size="sm"
                title={item.active ? undefined : t('chat.comingSoon')}
                variant="ghost"
              >
                {item.iconSrc ? (
                  <span
                    aria-hidden="true"
                    className="settings-nav-brand-icon size-icon-md"
                    style={{
                      maskImage: `url("${item.iconSrc}")`,
                      WebkitMaskImage: `url("${item.iconSrc}")`,
                    }}
                  />
                ) : item.icon ? (
                  <item.icon aria-hidden="true" className="size-icon-md" strokeWidth={1.7} />
                ) : null}
                <span>{item.label}</span>
              </Button>
            ))}
          </div>
        ))}
      </nav>
      <label className="settings-language">
        <Languages aria-hidden="true" className="size-icon-md" />
        <Select
          aria-label={t('language.label')}
          className="settings-language-select-trigger"
          onValueChange={(value) => {
            void i18n.changeLanguage(value);
          }}
          options={[
            { value: 'zh-CN', label: '简体中文' },
            { value: 'en-US', label: 'English' },
          ]}
          value={language}
        />
      </label>
      <div className="sidebar-footer settings-sidebar-footer">
        <div className="sidebar-profile">
          <span aria-hidden="true" className="sidebar-avatar">
            <UserRound className="size-icon-md" strokeWidth={1.7} />
          </span>
          <span className="sidebar-profile-name">{t('settings.profileName')}</span>
        </div>
        <Settings aria-hidden="true" className="settings-footer-icon size-icon-md" />
      </div>
    </aside>
  );
}
