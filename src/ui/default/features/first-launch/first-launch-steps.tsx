import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import { Mars, Shield, UserRound, Venus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  AccentColorId,
  ProcessAnimation,
  ProcessDensity,
} from '../../../../shared/contracts/appearance';
import { characterMarketSourceSchema } from '../../../../shared/contracts/character-market';
import {
  interfaceLanguageSchema,
  type InterfaceLanguage,
} from '../../../../shared/contracts/interface-language';
import { permissionModeSchema } from '../../../../shared/contracts/workspaces';
import { AccentColorSwatches } from '../../components/accent-color-swatches';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { getProcessDensityOptions } from '../../theme/process-density-options';
import { ProcessActivityIndicator } from '../chat/process-activity-indicator';
import type { FirstLaunchDraft, FirstLaunchProfileDraft } from './first-launch-draft';
import type { BackendFieldState } from './use-first-launch-initial-values';

type SetDraft = (change: (draft: FirstLaunchDraft) => FirstLaunchDraft) => void;

const GENDER_ICONS = { unspecified: Shield, male: Mars, female: Venus } as const;
const ANIMATIONS = ['grid', 'mobius', 'ring'] as const satisfies readonly ProcessAnimation[];
const ANIMATION_LABELS = {
  grid: 'settings.processAnimationGrid',
  mobius: 'settings.processAnimationMobius',
  ring: 'settings.processAnimationRing',
} as const;

function BackendNote({ state }: { state: BackendFieldState }) {
  const { t } = useTranslation('shell');
  if (state === 'ready') return null;
  return (
    <p className="command-setting-note first-launch-row-note">
      {state === 'waiting' ? t('firstLaunch.backendPending') : t('firstLaunch.backendUnavailable')}
    </p>
  );
}

export function ProfileStep({
  draft,
  setDraft,
  disabled,
  avatarUrl,
  avatarBusy,
  avatarNotice,
  onChooseAvatar,
  onRemoveAvatar,
}: {
  draft: FirstLaunchDraft;
  setDraft: SetDraft;
  disabled: boolean;
  avatarUrl: string | null;
  avatarBusy: boolean;
  avatarNotice: string | null;
  onChooseAvatar: () => void;
  onRemoveAvatar: () => void;
}) {
  const { t } = useTranslation('shell');
  const profile = draft.profile;
  const update = <Key extends keyof FirstLaunchProfileDraft>(
    key: Key,
    value: FirstLaunchProfileDraft[Key],
  ): void =>
    setDraft((current) =>
      current.profile ? { ...current, profile: { ...current.profile, [key]: value } } : current,
    );
  return (
    <div className="first-launch-step-body">
      <div className="first-launch-identity">
        <span aria-hidden="true" className="user-profile-avatar first-launch-avatar">
          {avatarUrl ? (
            <img alt="" className="user-avatar-image" src={avatarUrl} />
          ) : (
            <UserRound className="size-icon-lg" strokeWidth={1.6} />
          )}
        </span>
        <div className="first-launch-avatar-actions">
          <Button
            disabled={disabled || avatarBusy}
            onClick={onChooseAvatar}
            type="button"
            variant="outline"
          >
            {avatarUrl
              ? t('settings.userProfile.avatarChange')
              : t('settings.userProfile.avatarChoose')}
          </Button>
          {avatarUrl && (
            <Button
              disabled={disabled || avatarBusy}
              onClick={onRemoveAvatar}
              type="button"
              variant="ghost"
            >
              {t('settings.userProfile.avatarRemove')}
            </Button>
          )}
        </div>
        {avatarNotice && (
          <p className="first-launch-field-error" role="alert">
            {avatarNotice}
          </p>
        )}
      </div>
      <div className="user-profile-field-grid">
        <label className="user-profile-field" htmlFor="first-launch-nickname">
          <span>{t('settings.userProfile.nickname')}</span>
          <Input
            autoComplete="nickname"
            disabled={disabled || !profile}
            id="first-launch-nickname"
            maxLength={64}
            placeholder={t('settings.userProfile.nicknamePlaceholder')}
            value={profile?.nickname ?? ''}
            onChange={(event) => update('nickname', event.currentTarget.value)}
          />
        </label>
        <label className="user-profile-field" htmlFor="first-launch-call-preference">
          <span>{t('settings.userProfile.callPreference')}</span>
          <Input
            autoComplete="off"
            disabled={disabled || !profile}
            id="first-launch-call-preference"
            maxLength={128}
            placeholder={t('settings.userProfile.callPreferencePlaceholder')}
            value={profile?.callPreference ?? ''}
            onChange={(event) => update('callPreference', event.currentTarget.value)}
          />
        </label>
      </div>
      <div className="user-profile-field-grid">
        <fieldset className="user-profile-field user-profile-gender">
          <legend>{t('settings.userProfile.gender')}</legend>
          <div className="user-profile-gender-options">
            {(['unspecified', 'male', 'female'] as const).map((gender) => {
              const Icon = GENDER_ICONS[gender];
              return (
                <button
                  aria-pressed={profile?.gender === gender}
                  className="user-profile-gender-option"
                  data-gender={gender}
                  data-selected={profile?.gender === gender}
                  disabled={disabled || !profile}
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
        <div className="user-profile-field">
          <span id="first-launch-reply-language">{t('settings.userProfile.replyLanguage')}</span>
          <Select
            aria-labelledby="first-launch-reply-language"
            className="user-profile-select"
            disabled={disabled || !profile}
            options={[
              { value: 'auto', label: t('settings.userProfile.languages.auto') },
              { value: 'zh-CN', label: t('settings.profileMenu.simplifiedChinese') },
              { value: 'en-US', label: t('settings.profileMenu.english') },
            ]}
            value={profile?.replyLanguage}
            onValueChange={(value) => update('replyLanguage', value)}
          />
        </div>
      </div>
    </div>
  );
}

export function InterfaceStep({
  draft,
  setDraft,
  disabled,
  fixedAccent,
  savedAccentColorId,
  onLanguageChange,
}: {
  draft: FirstLaunchDraft;
  setDraft: SetDraft;
  disabled: boolean;
  fixedAccent: boolean;
  savedAccentColorId: AccentColorId | undefined;
  onLanguageChange: (language: InterfaceLanguage) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <div className="settings-preference-group first-launch-group">
      <div className="command-setting-row">
        <div>
          <h3 id="first-launch-interface-language">{t('firstLaunch.interfaceLanguage')}</h3>
          <p id="first-launch-interface-language-hint">{t('firstLaunch.interfaceLanguageHint')}</p>
        </div>
        <div className="command-setting-control">
          <Select
            aria-labelledby="first-launch-interface-language"
            aria-describedby="first-launch-interface-language-hint"
            disabled={disabled}
            options={interfaceLanguageSchema.options.map((language) => ({
              value: language,
              label:
                language === 'zh-CN'
                  ? t('settings.profileMenu.simplifiedChinese')
                  : t('settings.profileMenu.english'),
            }))}
            value={draft.interfaceLanguage}
            onValueChange={onLanguageChange}
          />
        </div>
      </div>
      {!fixedAccent && (
        <div className="command-setting-row">
          <div>
            <h3 id="first-launch-accent">{t('settings.accentColorTitle')}</h3>
            <p id="first-launch-accent-hint">{t('settings.accentColorDescription')}</p>
          </div>
          <AccentColorSwatches
            aria-labelledby="first-launch-accent"
            aria-describedby="first-launch-accent-hint"
            disabled={disabled || !savedAccentColorId}
            value={draft.accentColorId ?? savedAccentColorId}
            onChange={(accentColorId) => setDraft((current) => ({ ...current, accentColorId }))}
          />
        </div>
      )}
      <div className="command-setting-row">
        <div>
          <h3 id="first-launch-density">{t('settings.processDensityTitle')}</h3>
          <p id="first-launch-density-hint">{t('settings.processDensityDescription')}</p>
        </div>
        <div className="command-setting-control">
          <Select<ProcessDensity>
            aria-labelledby="first-launch-density"
            aria-describedby="first-launch-density-hint"
            disabled={disabled || !draft.processDensity}
            options={getProcessDensityOptions(t)}
            value={draft.processDensity ?? undefined}
            onValueChange={(processDensity) =>
              setDraft((current) => ({ ...current, processDensity }))
            }
          />
        </div>
      </div>
      <div className="command-setting-row">
        <div>
          <h3 id="first-launch-animation">{t('settings.processAnimationTitle')}</h3>
          <p id="first-launch-animation-hint">{t('settings.processAnimationDescription')}</p>
        </div>
        <RadioGroupPrimitive.Root
          aria-labelledby="first-launch-animation"
          aria-describedby="first-launch-animation-hint"
          className="first-launch-animation-options"
          disabled={disabled || !draft.processAnimation}
          orientation="horizontal"
          value={draft.processAnimation ?? ''}
          onValueChange={(value) =>
            setDraft((current) => ({ ...current, processAnimation: value as ProcessAnimation }))
          }
        >
          {ANIMATIONS.map((animation) => (
            <RadioGroupPrimitive.Item
              className="first-launch-animation-option"
              key={animation}
              value={animation}
            >
              <span className="first-launch-animation-preview">
                <ProcessActivityIndicator active animation={animation} />
              </span>
              <span>{t(ANIMATION_LABELS[animation])}</span>
            </RadioGroupPrimitive.Item>
          ))}
        </RadioGroupPrimitive.Root>
      </div>
    </div>
  );
}

export function WorkStep({
  draft,
  setDraft,
  disabled,
  backend,
}: {
  draft: FirstLaunchDraft;
  setDraft: SetDraft;
  disabled: boolean;
  backend: BackendFieldState;
}) {
  const { t } = useTranslation('shell');
  const permission = draft.permissionMode;
  const ready = backend === 'ready';
  return (
    <div className="settings-preference-group first-launch-group">
      <div className="command-setting-row">
        <div>
          <h3 id="first-launch-permission">{t('command.settings.permissionTitle')}</h3>
          <p id="first-launch-permission-hint">{t('command.settings.permissionDescription')}</p>
          <BackendNote state={backend} />
        </div>
        <div className="command-setting-control">
          <Select
            aria-labelledby="first-launch-permission"
            aria-describedby="first-launch-permission-hint"
            disabled={disabled || !ready || !permission}
            {...(permission === 'full' ? { className: 'ui-select-full-access' } : {})}
            options={permissionModeSchema.options.map((mode) => ({
              value: mode,
              label: t(`chat.permission_${mode}`),
              ...(mode === 'full' ? { className: 'ui-select-item-full-access' } : {}),
            }))}
            value={permission ?? undefined}
            onValueChange={(value) =>
              setDraft((current) => ({
                ...current,
                permissionMode: permissionModeSchema.parse(value),
              }))
            }
          />
        </div>
      </div>
      <div className="command-setting-row">
        <div>
          <h3 id="first-launch-market-source">{t('settings.marketSource')}</h3>
          <p id="first-launch-market-source-hint">{t('settings.marketSourceDescription')}</p>
          <BackendNote state={backend} />
        </div>
        <div className="command-setting-control">
          <Select
            aria-labelledby="first-launch-market-source"
            aria-describedby="first-launch-market-source-hint"
            disabled={disabled || !ready || !draft.marketSource}
            options={characterMarketSourceSchema.options.map((source) => ({
              value: source,
              label: t(`settings.marketSource_${source}`),
            }))}
            value={draft.marketSource ?? undefined}
            onValueChange={(value) =>
              setDraft((current) => ({
                ...current,
                marketSource: characterMarketSourceSchema.parse(value),
              }))
            }
          />
        </div>
      </div>
    </div>
  );
}
