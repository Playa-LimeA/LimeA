import { useEffect, useId, useRef } from 'react';
import { Building2, ImagePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import type { CompanyProfile } from '../team/team-company-store';
import {
  CompanyAssistantField,
  CompanyImageInput,
  CompanyNameInput,
  useCompanyDraft,
  type AssistantChoices,
} from '../team/team-company-form';

/** 工牌预览：只读展示封面、图标和名称，编辑时随草稿实时变化。 */
export function CompanyBadgePreview({
  name,
  icon,
  cover,
  compact = false,
}: {
  name: string;
  icon: string | null;
  cover: string | null;
  compact?: boolean;
}) {
  const { t } = useTranslation('shell');
  return (
    <span className="company-badge-preview" data-compact={compact || undefined} aria-hidden="true">
      <span className="company-badge-preview-cover">
        {cover ? <img src={cover} alt="" /> : !compact && <ImagePlus />}
      </span>
      <span className="company-badge-preview-identity">
        <span className="company-badge-preview-icon">
          {icon ? <img src={icon} alt="" /> : <Building2 />}
        </span>
        {!compact && <strong>{name.trim() || t('chat.team.companyName')}</strong>}
      </span>
    </span>
  );
}

export function CompanyProfileEditor({
  profile,
  assistantChoices,
  onSave,
  onDirtyChange,
}: {
  profile: CompanyProfile;
  assistantChoices: AssistantChoices;
  onSave: (draft: CompanyProfile) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { t } = useTranslation('shell');
  const nameId = useId();
  const assistantFieldId = useId();
  const draft = useCompanyDraft(profile, onSave);
  const { name, icon, cover, busy, dirty } = draft;
  const iconInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  return (
    <form
      className="company-profile-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void draft.submit();
      }}
    >
      <CompanyBadgePreview name={name} icon={icon} cover={cover} />
      <fieldset className="settings-preference-group company-profile-fields" disabled={busy}>
        <div className="command-setting-row">
          <div>
            <label htmlFor={nameId}>{t('chat.team.companyName')}</label>
          </div>
          <div className="company-profile-control">
            <CompanyNameInput id={nameId} draft={draft} />
          </div>
        </div>
        <div className="command-setting-row">
          <div>
            <h3>
              {t('chat.team.companyIcon')} <small>{t('chat.team.optional')}</small>
            </h3>
            <p>{t('chat.team.companyIconHint')}</p>
          </div>
          <div className="company-profile-image-control">
            <button
              type="button"
              className="company-profile-icon-thumb"
              aria-label={t('chat.team.companyIcon')}
              onClick={() => iconInput.current?.click()}
            >
              {icon ? <img src={icon} alt="" /> : <Building2 />}
            </button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => iconInput.current?.click()}
            >
              {t(icon ? 'chat.team.changeImage' : 'chat.team.uploadImage')}
            </Button>
            {icon && (
              <Button type="button" variant="ghost" size="sm" onClick={() => draft.setIcon(null)}>
                {t('chat.team.removeIcon')}
              </Button>
            )}
          </div>
          <CompanyImageInput
            inputRef={iconInput}
            label={t('chat.team.companyIcon')}
            onPick={(file) => void draft.pickImage(file, 'icon')}
          />
        </div>
        <div className="command-setting-row">
          <div>
            <h3>
              {t('chat.team.companyCover')} <small>{t('chat.team.optional')}</small>
            </h3>
            <p>{t('chat.team.companyCoverHint')}</p>
          </div>
          <div className="company-profile-image-control">
            <button
              type="button"
              className="company-profile-cover-thumb"
              aria-label={t('chat.team.companyCover')}
              onClick={() => coverInput.current?.click()}
            >
              {cover ? <img src={cover} alt="" /> : <ImagePlus />}
            </button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => coverInput.current?.click()}
            >
              {t(cover ? 'chat.team.changeImage' : 'chat.team.uploadImage')}
            </Button>
            {cover && (
              <Button type="button" variant="ghost" size="sm" onClick={() => draft.setCover(null)}>
                {t('chat.team.removeCover')}
              </Button>
            )}
          </div>
          <CompanyImageInput
            inputRef={coverInput}
            label={t('chat.team.companyCover')}
            onPick={(file) => void draft.pickImage(file, 'cover')}
          />
        </div>
        <div className="command-setting-row">
          <div>
            <label htmlFor={assistantFieldId}>{t('chat.team.selectAssistant')}</label>
          </div>
          <div className="company-profile-control">
            <CompanyAssistantField
              {...assistantChoices}
              fieldId={assistantFieldId}
              showLabel={false}
              value={draft.assistantMemberId}
              busy={busy}
              onChange={draft.setAssistantMemberId}
            />
          </div>
        </div>
      </fieldset>
      {draft.error && (
        <p className="team-company-error" role="alert">
          {draft.error}
        </p>
      )}
      <footer className="company-profile-actions">
        {draft.saved && !dirty && <span role="status">{t('chat.team.companySaved')}</span>}
        <Button type="button" variant="outline" disabled={busy || !dirty} onClick={draft.reset}>
          {t('chat.team.cancelCompany')}
        </Button>
        <Button type="submit" disabled={!name.trim() || busy || !dirty}>
          {t('chat.team.saveCompany')}
        </Button>
      </footer>
    </form>
  );
}
