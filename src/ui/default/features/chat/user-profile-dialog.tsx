import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { CalendarDays, Mars, Shield, UserRound, Venus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { DEFAULT_USER_PROFILE, type UserProfile } from '../../../../shared/contracts/user-profile';
import { Button } from '../../components/ui/button';
import { Calendar } from '../../components/ui/calendar';
import { Input } from '../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Select } from '../../components/ui/select';

/** 三档性别各自配一个图标，具体颜色由主题样式按 data-gender 指定。 */
const GENDER_ICONS = {
  unspecified: Shield,
  male: Mars,
  female: Venus,
} as const;

/** 把生日字符串（YYYY-MM-DD）转成日历控件需要的本地日期。 */
function parseBirthday(value: string): Date | undefined {
  if (!value) return undefined;
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return undefined;
  return new Date(year, month - 1, day);
}

/** 把日历选中的日期写回 YYYY-MM-DD，避免时区把日期偏移一天。 */
function formatBirthday(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface UserProfileDialogProps {
  open: boolean;
  container: HTMLElement | null;
  services: DesktopApi;
  onOpenChange: (open: boolean) => void;
}

export function UserProfileDialog({
  open,
  container,
  services,
  onOpenChange,
}: UserProfileDialogProps) {
  const { t, i18n } = useTranslation('shell');
  const [profile, setProfile] = useState<UserProfile>({ ...DEFAULT_USER_PROFILE });
  const [dialogContent, setDialogContent] = useState<HTMLDivElement | null>(null);
  const [birthdayOpen, setBirthdayOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    setLoadFailed(false);
    setSaveFailed(false);
    void services
      .getUserProfile()
      .then((saved) => {
        if (current) setProfile(saved);
      })
      .catch(() => {
        if (current) setLoadFailed(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [open, services]);

  if (!open || !container) return null;

  const update = <Key extends keyof UserProfile>(key: Key, value: UserProfile[Key]): void => {
    setProfile((current) => ({ ...current, [key]: value }));
    setSaveFailed(false);
  };

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (loading || saving || loadFailed) return;
    setSaving(true);
    setSaveFailed(false);
    try {
      const saved = await services.saveUserProfile(profile);
      setProfile(saved);
      onOpenChange(false);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const disabled = loading || saving || loadFailed;
  const birthdayDate = parseBirthday(profile.birthday);
  const birthdayLabel = birthdayDate
    ? new Intl.DateTimeFormat(i18n.resolvedLanguage, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }).format(birthdayDate)
    : t('settings.userProfile.birthdayPlaceholder');

  return (
    <DialogPrimitive.Root open onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Overlay className="user-profile-overlay" />
        <DialogPrimitive.Content
          aria-describedby="user-profile-description"
          className="user-profile-dialog"
          ref={setDialogContent}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            container.querySelector<HTMLInputElement>('#user-profile-nickname')?.focus();
          }}
        >
          <header className="user-profile-dialog-header">
            <div>
              <DialogPrimitive.Title className="user-profile-dialog-title">
                {t('settings.userProfile.title')}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description
                className="user-profile-dialog-description"
                id="user-profile-description"
              >
                {t('settings.userProfile.description')}
              </DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close asChild>
              <Button
                aria-label={t('settings.userProfile.close')}
                className="user-profile-close"
                disabled={saving}
                size="icon"
                variant="ghost"
              >
                <X aria-hidden="true" className="size-icon-md" />
              </Button>
            </DialogPrimitive.Close>
          </header>

          <form className="user-profile-form" onSubmit={(event) => void save(event)}>
            <div className="user-profile-identity">
              <span aria-hidden="true" className="user-profile-avatar">
                <UserRound className="size-icon-lg" strokeWidth={1.6} />
              </span>
              <div>
                <strong>{profile.nickname || t('settings.profileName')}</strong>
                <p>{t('settings.userProfile.localOnly')}</p>
              </div>
            </div>

            {loadFailed && (
              <p className="user-profile-error" role="alert">
                {t('settings.userProfile.loadFailed')}
              </p>
            )}
            {saveFailed && (
              <p className="user-profile-error" role="alert">
                {t('settings.userProfile.saveFailed')}
              </p>
            )}

            <div className="user-profile-fields">
              <div className="user-profile-field-grid">
                <label className="user-profile-field" htmlFor="user-profile-nickname">
                  <span>{t('settings.userProfile.nickname')}</span>
                  <Input
                    autoComplete="nickname"
                    disabled={disabled}
                    id="user-profile-nickname"
                    maxLength={64}
                    placeholder={t('settings.userProfile.nicknamePlaceholder')}
                    value={profile.nickname}
                    onChange={(event) => update('nickname', event.currentTarget.value)}
                  />
                </label>
                <label className="user-profile-field" htmlFor="user-profile-call-preference">
                  <span>{t('settings.userProfile.callPreference')}</span>
                  <Input
                    autoComplete="off"
                    disabled={disabled}
                    id="user-profile-call-preference"
                    maxLength={128}
                    placeholder={t('settings.userProfile.callPreferencePlaceholder')}
                    value={profile.callPreference}
                    onChange={(event) => update('callPreference', event.currentTarget.value)}
                  />
                </label>
              </div>

              <fieldset className="user-profile-field user-profile-gender">
                <legend>{t('settings.userProfile.gender')}</legend>
                <div className="user-profile-gender-options">
                  {(['unspecified', 'male', 'female'] as const).map((gender) => {
                    const Icon = GENDER_ICONS[gender];
                    return (
                      <button
                        aria-pressed={profile.gender === gender}
                        className="user-profile-gender-option"
                        data-gender={gender}
                        data-selected={profile.gender === gender}
                        disabled={disabled}
                        key={gender}
                        onClick={() => update('gender', gender)}
                        type="button"
                      >
                        <Icon
                          aria-hidden="true"
                          className="user-profile-gender-icon size-icon-md"
                          strokeWidth={1.8}
                        />
                        <span>{t(`settings.userProfile.genders.${gender}`)}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <div className="user-profile-field-grid">
                <div className="user-profile-field">
                  <span id="user-profile-birthday-label">{t('settings.userProfile.birthday')}</span>
                  <Popover open={birthdayOpen} onOpenChange={setBirthdayOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        aria-labelledby="user-profile-birthday-label"
                        className="user-profile-date-trigger"
                        data-placeholder={profile.birthday === ''}
                        disabled={disabled}
                        type="button"
                        variant="outline"
                      >
                        <CalendarDays aria-hidden="true" className="size-icon-md" />
                        <span>{birthdayLabel}</span>
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="user-profile-date-popover" container={dialogContent}>
                      <Calendar
                        captionLayout="dropdown"
                        defaultMonth={birthdayDate ?? new Date(2000, 0)}
                        disabled={{ after: new Date() }}
                        dropdownContainer={dialogContent}
                        mode="single"
                        selected={birthdayDate}
                        onSelect={(date) => {
                          if (!date) return;
                          update('birthday', formatBirthday(date));
                          setBirthdayOpen(false);
                        }}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
                <label className="user-profile-field" htmlFor="user-profile-city">
                  <span>{t('settings.userProfile.defaultCity')}</span>
                  <Input
                    autoComplete="address-level2"
                    disabled={disabled}
                    id="user-profile-city"
                    maxLength={128}
                    placeholder={t('settings.userProfile.defaultCityPlaceholder')}
                    value={profile.defaultCity}
                    onChange={(event) => update('defaultCity', event.currentTarget.value)}
                  />
                </label>
              </div>

              <label className="user-profile-field">
                <span id="user-profile-language-label">
                  {t('settings.userProfile.replyLanguage')}
                </span>
                <Select
                  aria-labelledby="user-profile-language-label"
                  className="user-profile-select"
                  contentClassName="user-profile-select-content"
                  disabled={disabled}
                  options={[
                    { value: 'auto', label: t('settings.userProfile.languages.auto') },
                    { value: 'zh-CN', label: t('settings.profileMenu.simplifiedChinese') },
                    { value: 'en-US', label: t('settings.profileMenu.english') },
                  ]}
                  portalContainer={dialogContent}
                  value={profile.replyLanguage}
                  onValueChange={(value) => update('replyLanguage', value)}
                />
              </label>
            </div>

            <footer className="user-profile-dialog-footer">
              <DialogPrimitive.Close asChild>
                <Button disabled={saving} type="button" variant="outline">
                  {t('settings.userProfile.cancel')}
                </Button>
              </DialogPrimitive.Close>
              <Button disabled={disabled} type="submit">
                {saving ? t('settings.userProfile.saving') : t('settings.userProfile.save')}
              </Button>
            </footer>
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
