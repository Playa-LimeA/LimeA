import {
  ArrowLeft,
  AudioLines,
  BarChart3,
  Blocks,
  BookOpenText,
  Bot,
  Box,
  Brain,
  BuildingComplex,
  Earth,
  FileText,
  Globe,
  Monitor,
  Palette,
  Settings2,
  SlidersHorizontal,
  TreePalm,
  Smartphone,
  Sparkles,
  Store,
  UserRound,
  UserRoundGroup,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon, type ScrapbookIconName } from '../../components/scrapbook-icon';
import { Button } from '../../components/ui/button';
import modelContextProtocol from '../../assets/model-vendors/model-context-protocol.svg?url';

type SettingsNavItem = {
  label: string;
  icon?: LucideIcon;
  iconSrc?: string;
  active?: boolean;
  page?: SettingsPageId;
};

export type SettingsPageId =
  | 'moments'
  | 'moments-members'
  | 'mcp'
  | 'memory'
  | 'computer'
  | 'browser'
  | 'company'
  | 'subagents'
  | 'general'
  | 'preferences'
  | 'appearance'
  | 'models'
  | 'services'
  | 'plugins'
  | 'skills'
  | 'knowledge'
  | 'speech'
  | 'usage'
  | 'profile'
  | 'disclaimer'
  | 'characters'
  | 'character-market'
  | 'plugin-market';

const pageIcons: Record<SettingsPageId, ScrapbookIconName> = {
  general: 'general',
  appearance: 'appearance',
  models: 'models',
  characters: 'characters',
  moments: 'moments',
  'moments-members': 'moments',
  'character-market': 'character-market',
  preferences: 'preferences',
  memory: 'memory',
  subagents: 'subagent',
  'plugin-market': 'plugin-market',
  plugins: 'plugins',
  mcp: 'mcp',
  skills: 'skill',
  computer: 'workspace',
  browser: 'browser-control',
  company: 'company',
  knowledge: 'knowledge',
  services: 'services',
  speech: 'speech-synthesis',
  usage: 'usage-stats',
  profile: 'profile',
  disclaimer: 'disclaimer',
};

export function SettingsSidebar({
  onBack,
  backLabel,
  isSaving,
  page = 'models',
  onPageChange,
}: {
  onBack: () => void;
  backLabel: string;
  page?: SettingsPageId;
  onPageChange?: (page: SettingsPageId) => void;
  isSaving: boolean;
}) {
  const { t } = useTranslation('shell');
  const groups: { label: string; items: SettingsNavItem[] }[] = [
    {
      label: t('settings.basicGroup'),
      items: [
        {
          label: t('settings.general'),
          icon: SlidersHorizontal,
          page: 'general',
          active: page === 'general',
        },
        {
          label: t('settings.appearance'),
          icon: Palette,
          page: 'appearance',
          active: page === 'appearance',
        },
        { label: t('chat.modelSettings'), icon: Box, page: 'models', active: page === 'models' },
        {
          label: t('settings.roleManagement'),
          icon: UserRoundGroup,
          page: 'characters',
          active: page === 'characters',
        },
        {
          label: t('chat.moments'),
          icon: TreePalm,
          page: 'moments',
          active: page === 'moments' || page === 'moments-members',
        },
        {
          label: t('settings.characterMarket'),
          icon: Store,
          page: 'character-market',
          active: page === 'character-market',
        },
        {
          label: t('settings.preferences'),
          icon: Settings2,
          page: 'preferences',
          active: page === 'preferences',
        },
      ],
    },
    {
      label: t('settings.agentGroup'),
      items: [
        { label: t('settings.memory'), icon: Brain, page: 'memory', active: page === 'memory' },
        {
          label: t('chat.subagentTab'),
          icon: Bot,
          page: 'subagents',
          active: page === 'subagents',
        },
        {
          label: t('chat.pluginMarket'),
          icon: Store,
          page: 'plugin-market',
          active: page === 'plugin-market',
        },
        { label: t('settings.plugins'), icon: Blocks, page: 'plugins', active: page === 'plugins' },
        {
          label: t('settings.mcp'),
          iconSrc: modelContextProtocol,
          page: 'mcp',
          active: page === 'mcp',
        },
        {
          label: t('settings.skills'),
          icon: Sparkles,
          page: 'skills',
          active: page === 'skills',
        },
        {
          label: t('settings.browserControl'),
          icon: Globe,
          page: 'browser',
          active: page === 'browser',
        },
        {
          label: t('settings.computerControl'),
          icon: Monitor,
          page: 'computer',
          active: page === 'computer',
        },
        {
          label: t('settings.company'),
          icon: BuildingComplex,
          page: 'company',
          active: page === 'company',
        },
        {
          label: t('settings.knowledgeBase'),
          icon: BookOpenText,
          page: 'knowledge',
          active: page === 'knowledge',
        },
        {
          label: t('settings.serviceConfiguration'),
          icon: Earth,
          page: 'services',
          active: page === 'services',
        },
      ],
    },
    {
      label: t('settings.channelGroup'),
      items: [{ label: t('settings.connectPhone'), icon: Smartphone }],
    },
    {
      label: t('settings.voiceGroup'),
      items: [
        {
          label: t('settings.speechSynthesis'),
          icon: AudioLines,
          page: 'speech',
          active: page === 'speech',
        },
      ],
    },
    {
      label: t('settings.dataGroup'),
      items: [
        {
          label: t('settings.usage'),
          icon: BarChart3,
          page: 'usage',
          active: page === 'usage',
        },
      ],
    },
  ];
  const navigationItem = (item: SettingsNavItem) => (
    <Button
      key={item.label}
      aria-current={item.active ? 'page' : undefined}
      className="settings-nav-item"
      disabled={!item.page || isSaving}
      onClick={() => {
        if (item.page) onPageChange?.(item.page);
      }}
      size="sm"
      title={item.page ? undefined : t('chat.comingSoon')}
      variant="ghost"
    >
      <ScrapbookIcon
        aria-hidden="true"
        className="size-icon-md"
        name={item.page ? pageIcons[item.page] : 'connect-phone'}
        {...(item.icon ? { fallback: item.icon } : {})}
        strokeWidth={1.7}
      >
        {item.iconSrc && (
          <span
            aria-hidden="true"
            className="settings-nav-brand-icon size-icon-md"
            style={{
              maskImage: `url("${item.iconSrc}")`,
              WebkitMaskImage: `url("${item.iconSrc}")`,
            }}
          />
        )}
      </ScrapbookIcon>
      <span>{item.label}</span>
    </Button>
  );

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
        {backLabel}
      </Button>
      <nav aria-label={t('settings.title')} className="settings-navigation">
        {groups.map((group) => (
          <div className="settings-nav-group" key={group.label}>
            <div className="settings-nav-label">{group.label}</div>
            {group.items.map(navigationItem)}
          </div>
        ))}
      </nav>
      <nav aria-label={t('settings.profilePage.navigation')} className="settings-footer-navigation">
        {navigationItem({
          label: t('settings.profilePage.title'),
          icon: UserRound,
          page: 'profile',
          active: page === 'profile',
        })}
        {navigationItem({
          label: t('disclaimer.navLabel'),
          icon: FileText,
          page: 'disclaimer',
          active: page === 'disclaimer',
        })}
      </nav>
    </aside>
  );
}
