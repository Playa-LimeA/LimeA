import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Store } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { maxMemberPositionTitleLength, type MemberPosition } from '../team/team-company-store';
import { TeamAvatar, type TeamPerson } from '../team/team-conversations';
import { CompanyPositionMarket } from './company-position-market';

export function CompanyMemberPositionEditor({
  person,
  services,
  position,
  onBack,
  onSave,
}: {
  person: TeamPerson;
  services: DesktopApi;
  position: MemberPosition | undefined;
  onBack: () => void;
  onSave: (position: MemberPosition) => Promise<void>;
}) {
  const { t } = useTranslation('shell');
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const promptId = useId();
  const hintId = useId();
  const [title, setTitle] = useState(position?.title ?? '');
  const [prompt, setPrompt] = useState(position?.prompt ?? '');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [marketOpen, setMarketOpen] = useState(false);
  const dirty =
    title.trim() !== (position?.title ?? '') || prompt.trim() !== (position?.prompt ?? '');

  useEffect(() => {
    if (!marketOpen) heading.current?.focus();
  }, [marketOpen]);

  async function save() {
    if (busy || !dirty) return;
    setBusy(true);
    setFailed(false);
    try {
      await onSave({ title, prompt });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (marketOpen)
    return (
      <CompanyPositionMarket
        services={services}
        onBack={() => setMarketOpen(false)}
        onUse={({ name, prompt }) => {
          setTitle(name);
          setPrompt(prompt);
          setFailed(false);
          setMarketOpen(false);
        }}
      />
    );

  return (
    <>
      <div className="company-position-toolbar">
        <Button
          type="button"
          className="company-settings-back"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" />
          {t('chat.team.backToCompanyMembers')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setMarketOpen(true)}
        >
          <Store aria-hidden="true" />
          {t('chat.team.positionMarket.title')}
        </Button>
      </div>
      <header className="settings-page-header company-position-header">
        <TeamAvatar people={[person]} />
        <h1 ref={heading} tabIndex={-1}>
          {t('chat.team.memberPosition', { name: person.name })}
        </h1>
      </header>
      <form
        className="company-profile-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className="settings-preference-group company-position-fields" disabled={busy}>
          <div className="company-position-field">
            <label htmlFor={titleId} className="settings-field-label">
              {t('chat.team.memberPositionTitle')}
            </label>
            <Input
              id={titleId}
              className="company-position-title"
              maxLength={maxMemberPositionTitleLength}
              placeholder={t('chat.team.defaultMemberPosition')}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
                )
                  event.preventDefault();
              }}
            />
          </div>
          <div className="company-position-field">
            <label htmlFor={promptId} className="settings-field-label">
              {t('chat.team.memberPositionPrompt')}
            </label>
            <Textarea
              id={promptId}
              aria-describedby={hintId}
              placeholder={t('chat.team.memberPositionPromptPlaceholder')}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
            <p id={hintId} className="company-position-hint">
              {t('chat.team.memberPositionPromptHint')}
            </p>
          </div>
        </fieldset>
        {failed && (
          <p className="team-company-error" role="alert">
            {t('chat.team.memberPositionSaveError')}
          </p>
        )}
        <footer className="company-profile-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={onBack}>
            {t('chat.team.cancelCompany')}
          </Button>
          <Button type="submit" disabled={busy || !dirty}>
            {t('chat.team.saveCompany')}
          </Button>
        </footer>
      </form>
    </>
  );
}
