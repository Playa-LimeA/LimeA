import { useId, useRef, useState } from 'react';
import { ArrowRight, Building2, ImagePlus, Pencil, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select, type SelectOption } from '../../components/ui/select';
import { prepareImagePreview } from '../../components/prepare-image-preview';
import { loadCompany, type CompanyProfile } from './team-company-store';
import { assistantId, privateId, TeamAvatar, type TeamPerson } from './team-conversations';
import './team-company.css';

interface AssistantChoices {
  members: TeamPerson[];
  loadState: 'loading' | 'ready' | 'failed';
}

function CompanyAssistantField({
  members,
  loadState,
  value,
  busy,
  onChange,
}: AssistantChoices & {
  value: string | null;
  busy: boolean;
  onChange: (id: string | null) => void;
}) {
  const { t } = useTranslation('shell');
  const fieldId = useId();
  const options: SelectOption[] = [{ value: assistantId, label: t('chat.team.defaultAssistant') }];
  for (const person of members) {
    options.push({
      value: privateId(person.id),
      label: (
        <span className="team-assistant-option">
          <TeamAvatar people={[person]} />
          {person.name}
        </span>
      ),
    });
  }
  if (value && !members.some((person) => person.id === value)) {
    options.push({
      value: privateId(value),
      label: t(
        loadState === 'ready' ? 'chat.team.unavailableAssistant' : 'chat.assistantPage.title',
      ),
      disabled: true,
    });
  }
  const needsMembers = !value && !members.length;
  return (
    <>
      <label className="team-company-field-caption" htmlFor={fieldId}>
        {t('chat.team.selectAssistant')}
      </label>
      <Select
        id={fieldId}
        value={value ? privateId(value) : assistantId}
        options={options}
        disabled={busy || loadState !== 'ready' || needsMembers}
        onValueChange={(next) => {
          if (next === assistantId) onChange(null);
          else {
            const person = members.find((member) => privateId(member.id) === next);
            if (person) onChange(person.id);
          }
        }}
      />
      {needsMembers && loadState === 'ready' && (
        <small className="team-assistant-hint">{t('chat.team.inviteForAssistant')}</small>
      )}
    </>
  );
}

export function TeamCompanyLoading({ failed }: { failed: boolean }) {
  const { t } = useTranslation('shell');
  return (
    <div className="team-company-status" role="status">
      {failed ? (
        <>
          <p>{t('chat.team.companyLoadError')}</p>
          <Button variant="outline" onClick={() => void loadCompany()}>
            {t('chat.team.retryCompany')}
          </Button>
        </>
      ) : (
        t('chat.team.loadingCompany')
      )}
    </div>
  );
}

export function TeamCompanyForm({
  profile,
  onSave,
  inSettings = false,
  assistantChoices,
}: {
  profile: CompanyProfile | null;
  onSave: (draft: CompanyProfile) => Promise<void>;
  inSettings?: boolean;
  assistantChoices?: AssistantChoices;
}) {
  const { t } = useTranslation('shell');
  const headingId = useId();
  const nameId = useId();
  const [name, setName] = useState(profile?.name ?? '');
  const [icon, setIcon] = useState(profile?.icon ?? null);
  const [cover, setCover] = useState(profile?.cover ?? null);
  const [assistantMemberId, setAssistantMemberId] = useState(profile?.assistantMemberId ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const iconInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const dirty =
    !profile ||
    name.trim() !== profile.name ||
    icon !== profile.icon ||
    cover !== profile.cover ||
    assistantMemberId !== profile.assistantMemberId;

  async function pickImage(file: File | undefined, kind: 'icon' | 'cover') {
    if (!file) return;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const value =
        kind === 'icon'
          ? await prepareImagePreview(file, 256, 256)
          : await prepareImagePreview(file, 1024, 588);
      if (kind === 'icon') setIcon(value);
      else setCover(value);
    } catch {
      setError(t('chat.team.companyImageError'));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!name.trim() || busy || !dirty) return;
    setBusy(true);
    setError('');
    try {
      await onSave({ name: name.trim(), icon, cover, assistantMemberId });
      setName(name.trim());
      setSaved(true);
    } catch {
      setError(t('chat.team.companySaveError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className={inSettings ? 'team-company-settings-form' : 'team-company-page'}
      aria-labelledby={headingId}
    >
      <form
        className="team-company-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!composing.current) void submit();
        }}
      >
        <header className={inSettings ? 'settings-page-header' : undefined}>
          <h1 id={headingId}>{t(inSettings ? 'settings.company' : 'chat.team.createCompany')}</h1>
          <p>{t(profile ? 'chat.team.editCompanyHelp' : 'chat.team.createCompanyHelp')}</p>
        </header>
        <fieldset className="team-company-fields" disabled={busy}>
          <div className="team-company-details">
            <label htmlFor={nameId}>{t('chat.team.companyName')}</label>
            <Input
              id={nameId}
              required
              maxLength={80}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setSaved(false);
              }}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
                )
                  event.preventDefault();
              }}
            />
            <span className="team-company-field-caption">
              {t('chat.team.companyIcon')} <small>{t('chat.team.optional')}</small>
            </span>
            <div className="team-company-icon-row">
              <button
                type="button"
                className="team-company-icon-upload"
                aria-label={t('chat.team.companyIcon')}
                onClick={() => iconInput.current?.click()}
              >
                {icon ? <img src={icon} alt="" /> : <Building2 />}
                <span>{icon ? <Pencil /> : <Plus />}</span>
              </button>
              {icon && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setIcon(null)}>
                  {t('chat.team.removeIcon')}
                </Button>
              )}
            </div>
            <input
              ref={iconInput}
              type="file"
              hidden
              accept="image/png,image/jpeg,image/webp"
              aria-label={t('chat.team.companyIcon')}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                void pickImage(file, 'icon');
              }}
            />
            {profile && assistantChoices && (
              <CompanyAssistantField
                {...assistantChoices}
                value={assistantMemberId}
                busy={busy}
                onChange={(memberId) => {
                  setAssistantMemberId(memberId);
                  setSaved(false);
                }}
              />
            )}
          </div>
          <div className="team-company-cover-field">
            <span className="team-company-field-caption">
              {t('chat.team.companyCover')} <small>{t('chat.team.optional')}</small>
            </span>
            <div className="team-company-cover-wrap">
              <button
                type="button"
                className="team-company-cover"
                aria-label={t('chat.team.companyCover')}
                onClick={() => coverInput.current?.click()}
              >
                <span className="team-company-cover-art">
                  {cover ? (
                    <img src={cover} alt="" />
                  ) : (
                    <span>
                      <ImagePlus />
                      {t('chat.team.uploadCover')}
                    </span>
                  )}
                </span>
                <strong>{name.trim() || t('chat.team.companyName')}</strong>
              </button>
              {cover && (
                <button
                  className="team-company-cover-remove"
                  type="button"
                  aria-label={t('chat.team.removeCover')}
                  onClick={() => setCover(null)}
                >
                  <X />
                </button>
              )}
            </div>
            <input
              ref={coverInput}
              type="file"
              hidden
              accept="image/png,image/jpeg,image/webp"
              aria-label={t('chat.team.companyCover')}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                void pickImage(file, 'cover');
              }}
            />
          </div>
        </fieldset>
        {error && (
          <p className="team-company-error" role="alert">
            {error}
          </p>
        )}
        <footer>
          {saved && !dirty && <span role="status">{t('chat.team.companySaved')}</span>}
          {profile && (
            <Button
              type="button"
              variant="outline"
              disabled={busy || !dirty}
              onClick={() => {
                setName(profile.name);
                setIcon(profile.icon);
                setCover(profile.cover);
                setAssistantMemberId(profile.assistantMemberId);
                setError('');
                setSaved(false);
              }}
            >
              {t('chat.team.cancelCompany')}
            </Button>
          )}
          <Button type="submit" disabled={!name.trim() || busy || !dirty}>
            {t(profile ? 'chat.team.saveCompany' : 'chat.team.createCompany')}
            {!profile && <ArrowRight />}
          </Button>
        </footer>
      </form>
    </section>
  );
}
