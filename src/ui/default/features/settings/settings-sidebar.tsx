import { ArrowLeft, BarChart3, Blocks, Bot, Box, Brain, Globe, Keyboard, Languages, Monitor, Palette, Plug, Settings, SlidersHorizontal, Sparkles, Terminal, UserRound, Webhook } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';

export function SettingsSidebar({ onBack, isSaving }: { onBack: () => void; isSaving: boolean }) {
  const { t, i18n } = useTranslation('shell');
  const language = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const groups: { label: string; items: { label: string; icon: LucideIcon; active?: boolean }[] }[] = [
    { label: t('settings.basicGroup'), items: [
      { label: t('settings.general'), icon: SlidersHorizontal },
      { label: t('settings.appearance'), icon: Palette },
      { label: t('chat.modelSettings'), icon: Box, active: true },
      { label: t('settings.browserControl'), icon: Globe },
      { label: t('settings.computerControl'), icon: Monitor },
      { label: t('settings.shortcuts'), icon: Keyboard },
    ] },
    { label: t('settings.agentGroup'), items: [
      { label: t('settings.memory'), icon: Brain },
      { label: t('chat.subagentTab'), icon: Bot },
      { label: t('settings.plugins'), icon: Blocks },
      { label: t('settings.mcpServers'), icon: Plug },
      { label: t('settings.skills'), icon: Sparkles },
      { label: t('settings.commands'), icon: Terminal },
      { label: t('settings.hooks'), icon: Webhook },
    ] },
    { label: t('settings.dataGroup'), items: [
      { label: t('settings.usage'), icon: BarChart3 },
    ] },
  ];

  return (
    <aside aria-label={t('settings.navigation')} className="settings-sidebar">
      <Button className="settings-back" disabled={isSaving} onClick={onBack} size="sm" variant="ghost">
        <ArrowLeft aria-hidden="true" size={16} />
        {t('settings.backToWorkspace')}
      </Button>
      <nav aria-label={t('settings.title')} className="settings-navigation">
        {groups.map((group) => (
          <div className="settings-nav-group" key={group.label}>
            <div className="settings-nav-label">{group.label}</div>
            {group.items.map((item) => (
              <Button aria-current={item.active ? 'page' : undefined} className="settings-nav-item" disabled={!item.active} key={item.label} size="sm" title={item.active ? undefined : t('chat.comingSoon')} variant="ghost">
                <item.icon aria-hidden="true" size={16} strokeWidth={1.7} />
                <span>{item.label}</span>
              </Button>
            ))}
          </div>
        ))}
      </nav>
      <label className="settings-language">
        <Languages aria-hidden="true" size={15} />
        <select aria-label={t('language.label')} onChange={(event) => { void i18n.changeLanguage(event.currentTarget.value); }} value={language}>
          <option value="zh-CN">简体中文</option>
          <option value="en-US">English</option>
        </select>
      </label>
      <div className="sidebar-footer settings-sidebar-footer">
        <div className="sidebar-profile">
          <span aria-hidden="true" className="sidebar-avatar"><UserRound size={16} strokeWidth={1.7} /></span>
          <span className="sidebar-profile-name">{t('settings.profileName')}</span>
        </div>
        <Settings aria-hidden="true" className="settings-footer-icon" size={16} />
      </div>
    </aside>
  );
}
