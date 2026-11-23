import { useRef, useState } from 'react';
import { ArrowRight, Building2, ImagePlus, Pencil, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { prepareImagePreview } from '../../components/prepare-image-preview';
import type { CompanyProfile } from './team-company-store';
import './team-company.css';

export function TeamCompanyForm({
  profile,
  onSave,
  onCancel,
}: {
  profile: CompanyProfile | null;
  onSave: (draft: CompanyProfile) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation('shell');
  const [name, setName] = useState(profile?.name ?? '');
  const [icon, setIcon] = useState(profile?.icon ?? null);
  const [cover, setCover] = useState(profile?.cover ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const iconInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);

  async function pickImage(file: File | undefined, kind: 'icon' | 'cover') {
    if (!file) return;
    setBusy(true);
    setError('');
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
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSave({ name: name.trim(), icon, cover });
    } catch {
      setError(t('chat.team.companySaveError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="team-company-page" aria-labelledby="team-company-heading">
      <form
        className="team-company-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!composing.current) void submit();
        }}
      >
        <header>
          <h1 id="team-company-heading">
            {t(profile ? 'chat.team.editCompany' : 'chat.team.createCompany')}
          </h1>
          <p>{t(profile ? 'chat.team.editCompanyHelp' : 'chat.team.createCompanyHelp')}</p>
        </header>
        <fieldset className="team-company-fields" disabled={busy}>
          <div className="team-company-details">
            <label htmlFor="team-company-name">{t('chat.team.companyName')}</label>
            <Input
              id="team-company-name"
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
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
            <small>{t('chat.team.coverPurpose')}</small>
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
          {profile && (
            <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
              {t('chat.team.cancelCompany')}
            </Button>
          )}
          <Button type="submit" disabled={!name.trim() || busy}>
            {t(profile ? 'chat.team.saveCompany' : 'chat.team.createCompany')}
            {!profile && <ArrowRight />}
          </Button>
        </footer>
      </form>
    </section>
  );
}
