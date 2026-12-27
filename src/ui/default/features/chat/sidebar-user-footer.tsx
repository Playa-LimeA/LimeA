import {
  Bug,
  Check,
  ChevronRight,
  Languages,
  LogOut,
  Megaphone,
  Package,
  Palette,
  Settings,
  UserRound,
} from 'lucide-react';
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import packageJson from '../../../../../package.json';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { Button } from '../../components/ui/button';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useAppearanceSettings } from '../../theme/appearance-settings-context';
import { getAppearanceThemeOptions, themeLabels } from '../../theme/appearance-theme-options';
import { AnnouncementDialog } from '../announcements/announcement-dialog';
import { selectAnnouncementMarkdown, useAnnouncements } from '../announcements/announcement-store';

const ISSUE_REPORT_URL = 'https://github.com/Playa-LimeA/LimeA/issues/new?template=bug_report.yml';

interface SidebarUserFooterProps {
  services: DesktopApi;
  nickname: string;
  avatarUrl: string | null;
  onOpenProfile: () => void;
  onOpenSettings: () => void;
  onOpenGeneralSettings: () => void;
  onQuit: () => void;
}

export function SidebarUserFooter({
  services,
  nickname,
  avatarUrl,
  onOpenProfile,
  onOpenSettings,
  onOpenGeneralSettings,
  onQuit,
}: SidebarUserFooterProps) {
  const { t, i18n } = useTranslation('shell');
  const appearance = useAppearanceSettings();
  const colorScheme = appearance.settings?.colorScheme ?? 'dark';
  const themes = getAppearanceThemeOptions(t);
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const profileMenuTrigger = useRef<HTMLButtonElement>(null);
  const openAnnouncementsAfterMenu = useRef(false);
  const { view, refresh, acknowledge } = useAnnouncements(services);
  const english = Boolean(i18n.resolvedLanguage?.startsWith('en'));
  const newsLabel = t('settings.profileMenu.news');
  const unread =
    view.snapshot?.unread && selectAnnouncementMarkdown(view.snapshot.content, english);
  const profileMenuLanguage = english
    ? t('settings.profileMenu.english')
    : t('settings.profileMenu.simplifiedChinese');
  return (
    <div className="sidebar-footer">
      <DropdownMenuPrimitive.Root>
        <DropdownMenuPrimitive.Trigger asChild>
          <Button
            aria-label={t('settings.profileMenu.trigger')}
            className="sidebar-profile"
            ref={profileMenuTrigger}
            title={t('settings.profileMenu.trigger')}
            variant="ghost"
          >
            <span aria-hidden="true" className="sidebar-avatar">
              {avatarUrl ? (
                <img alt="" className="user-avatar-image" src={avatarUrl} />
              ) : (
                <UserRound className="size-icon-md" strokeWidth={1.7} />
              )}
            </span>
            <span className="sidebar-profile-name">{nickname || t('settings.profileName')}</span>
          </Button>
        </DropdownMenuPrimitive.Trigger>
        <DropdownMenuPrimitive.Portal>
          <DropdownMenuPrimitive.Content
            align="start"
            className="sidebar-profile-menu"
            collisionPadding={8}
            onCloseAutoFocus={(event) => {
              if (!openAnnouncementsAfterMenu.current) return;
              openAnnouncementsAfterMenu.current = false;
              event.preventDefault();
              setAnnouncementOpen(true);
            }}
            side="top"
            sideOffset={8}
          >
            <DropdownMenuPrimitive.Label className="sidebar-profile-menu-identity">
              <span aria-hidden="true" className="sidebar-profile-menu-avatar">
                {avatarUrl ? (
                  <img alt="" className="user-avatar-image" src={avatarUrl} />
                ) : (
                  <UserRound className="size-icon-md" strokeWidth={1.7} />
                )}
              </span>
              <span className="sidebar-profile-menu-name">
                {nickname || t('settings.profileName')}
              </span>
            </DropdownMenuPrimitive.Label>
            <DropdownMenuPrimitive.Separator className="sidebar-profile-menu-separator" />
            <DropdownMenuPrimitive.Item
              className="sidebar-profile-menu-item"
              onSelect={onOpenProfile}
            >
              <ScrapbookIcon name="profile" fallback={UserRound} className="size-icon-md" />
              <span>{t('settings.profileMenu.profile')}</span>
            </DropdownMenuPrimitive.Item>
            <DropdownMenuPrimitive.Sub>
              <DropdownMenuPrimitive.SubTrigger className="sidebar-profile-menu-item">
                <ScrapbookIcon name="palette" fallback={Palette} className="size-icon-md" />
                <span>{t('settings.profileMenu.theme')}</span>
                <span className="sidebar-profile-menu-value">{t(themeLabels[colorScheme])}</span>
                <ChevronRight
                  aria-hidden="true"
                  className="sidebar-profile-menu-chevron size-icon-sm"
                />
              </DropdownMenuPrimitive.SubTrigger>
              <DropdownMenuPrimitive.Portal>
                <DropdownMenuPrimitive.SubContent
                  className="sidebar-profile-menu sidebar-profile-menu-subcontent"
                  collisionPadding={8}
                  sideOffset={6}
                >
                  <DropdownMenuPrimitive.RadioGroup
                    value={colorScheme}
                    onValueChange={(selected) => {
                      const value = themes.find((option) => option.value === selected)?.value;
                      if (!value) return;
                      appearance.update((current) =>
                        current.colorScheme === value
                          ? current
                          : { ...current, colorScheme: value },
                      );
                    }}
                  >
                    {themes.map(({ value: scheme, label }) => (
                      <DropdownMenuPrimitive.RadioItem
                        className="sidebar-profile-menu-item sidebar-profile-menu-subitem"
                        disabled={!appearance.settings}
                        key={scheme}
                        value={scheme}
                      >
                        <DropdownMenuPrimitive.ItemIndicator className="sidebar-profile-menu-check">
                          <Check aria-hidden="true" className="size-icon-sm" />
                        </DropdownMenuPrimitive.ItemIndicator>
                        <span>{label}</span>
                      </DropdownMenuPrimitive.RadioItem>
                    ))}
                  </DropdownMenuPrimitive.RadioGroup>
                </DropdownMenuPrimitive.SubContent>
              </DropdownMenuPrimitive.Portal>
            </DropdownMenuPrimitive.Sub>
            <DropdownMenuPrimitive.Sub>
              <DropdownMenuPrimitive.SubTrigger className="sidebar-profile-menu-item">
                <ScrapbookIcon name="languages" fallback={Languages} className="size-icon-md" />
                <span>{t('settings.profileMenu.language')}</span>
                <span className="sidebar-profile-menu-value">{profileMenuLanguage}</span>
                <ChevronRight
                  aria-hidden="true"
                  className="sidebar-profile-menu-chevron size-icon-sm"
                />
              </DropdownMenuPrimitive.SubTrigger>
              <DropdownMenuPrimitive.Portal>
                <DropdownMenuPrimitive.SubContent
                  className="sidebar-profile-menu sidebar-profile-menu-subcontent"
                  collisionPadding={8}
                  sideOffset={6}
                >
                  <DropdownMenuPrimitive.RadioGroup
                    value={i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN'}
                    onValueChange={(value) => void i18n.changeLanguage(value)}
                  >
                    <DropdownMenuPrimitive.RadioItem
                      className="sidebar-profile-menu-item sidebar-profile-menu-subitem"
                      value="zh-CN"
                    >
                      <DropdownMenuPrimitive.ItemIndicator className="sidebar-profile-menu-check">
                        <Check aria-hidden="true" className="size-icon-sm" />
                      </DropdownMenuPrimitive.ItemIndicator>
                      <span>{t('settings.profileMenu.simplifiedChinese')}</span>
                    </DropdownMenuPrimitive.RadioItem>
                    <DropdownMenuPrimitive.RadioItem
                      className="sidebar-profile-menu-item sidebar-profile-menu-subitem"
                      value="en-US"
                    >
                      <DropdownMenuPrimitive.ItemIndicator className="sidebar-profile-menu-check">
                        <Check aria-hidden="true" className="size-icon-sm" />
                      </DropdownMenuPrimitive.ItemIndicator>
                      <span>{t('settings.profileMenu.english')}</span>
                    </DropdownMenuPrimitive.RadioItem>
                  </DropdownMenuPrimitive.RadioGroup>
                </DropdownMenuPrimitive.SubContent>
              </DropdownMenuPrimitive.Portal>
            </DropdownMenuPrimitive.Sub>
            <DropdownMenuPrimitive.Separator className="sidebar-profile-menu-separator" />
            <DropdownMenuPrimitive.Item
              className="sidebar-profile-menu-item"
              onSelect={() => window.open(ISSUE_REPORT_URL, '_blank', 'noreferrer')}
            >
              <ScrapbookIcon name="debug" fallback={Bug} className="size-icon-md" />
              <span>{t('settings.profileMenu.issue')}</span>
            </DropdownMenuPrimitive.Item>
            <DropdownMenuPrimitive.Item
              className="sidebar-profile-menu-item"
              onSelect={onOpenGeneralSettings}
            >
              <Package aria-hidden="true" className="size-icon-md" />
              <span>{t('settings.profileMenu.version')}</span>
              <span className="sidebar-profile-menu-value">v{packageJson.version}</span>
            </DropdownMenuPrimitive.Item>
            <DropdownMenuPrimitive.Item
              aria-label={unread ? t('announcements.unreadMenu', { news: newsLabel }) : undefined}
              className="sidebar-profile-menu-item"
              onSelect={() => {
                openAnnouncementsAfterMenu.current = true;
              }}
              textValue={newsLabel}
            >
              <ScrapbookIcon name="announcement" fallback={Megaphone} className="size-icon-md" />
              <span>{newsLabel}</span>
              {unread && <span aria-hidden="true" className="sidebar-profile-menu-dot" />}
            </DropdownMenuPrimitive.Item>
            <DropdownMenuPrimitive.Separator className="sidebar-profile-menu-separator" />
            <DropdownMenuPrimitive.Item className="sidebar-profile-menu-item" onSelect={onQuit}>
              <ScrapbookIcon name="power" fallback={LogOut} className="size-icon-md" />
              <span>{t('appMenu.quit')}</span>
            </DropdownMenuPrimitive.Item>
          </DropdownMenuPrimitive.Content>
        </DropdownMenuPrimitive.Portal>
      </DropdownMenuPrimitive.Root>
      <AnnouncementDialog
        acknowledge={acknowledge}
        onOpenChange={setAnnouncementOpen}
        open={announcementOpen}
        refresh={refresh}
        trigger={profileMenuTrigger}
        view={view}
      />
      <Button
        aria-label={t('settings.open')}
        className="sidebar-settings"
        onClick={onOpenSettings}
        size="icon-sm"
        title={t('settings.open')}
        variant="ghost"
      >
        <ScrapbookIcon
          name="general"
          fallback={Settings}
          className="size-icon-md"
          strokeWidth={1.8}
        />
      </Button>
    </div>
  );
}

export function SidebarActionToast({ saveFailed = false }: { saveFailed?: boolean }) {
  const { t } = useTranslation('shell');
  const appearance = useAppearanceSettings();
  if (!saveFailed && !appearance.error) return null;
  return (
    <div
      className="sidebar-action-toast"
      data-appearance-error={Boolean(appearance.error)}
      role="alert"
    >
      {appearance.error === 'read'
        ? t('settings.appearanceReadFailed')
        : appearance.error === 'save'
          ? t('settings.appearanceSaveFailed')
          : t('chat.sidebarSaveFailed')}
      {appearance.error === 'read' && (
        <Button onClick={appearance.reload} size="sm" type="button" variant="ghost">
          {t('settings.appearanceRetry')}
        </Button>
      )}
    </div>
  );
}
