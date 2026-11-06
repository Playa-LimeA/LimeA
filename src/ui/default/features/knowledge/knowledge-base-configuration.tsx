import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { KnowledgeBase } from '../../../../shared/contracts/knowledge';
import type { KnowledgeApi, KnowledgeReply } from '../../../../shared/contracts/knowledge-api';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';

export function KnowledgeBaseConfiguration({
  base,
  services,
  onBack,
  onSaved,
}: {
  base: KnowledgeBase | null;
  services: KnowledgeApi;
  onBack(): void;
  onSaved(reply: KnowledgeReply): void;
}) {
  const { t } = useTranslation('shell');
  const [name, setName] = useState(base?.name ?? '');
  const [purpose, setPurpose] = useState(base?.purpose ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const saving = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameInput.current?.focus();
  }, []);

  async function save() {
    if (saving.current || !name.trim()) return;
    saving.current = true;
    setPending(true);
    setError(false);
    try {
      const reply = await services.knowledgeRequest(
        base
          ? { action: 'updateBase', baseId: base.baseId, name: name.trim(), purpose }
          : { action: 'createBase', name: name.trim(), purpose },
      );
      onSaved(reply);
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return (
    <section className="settings-page knowledge-settings-page knowledge-configuration-page">
      <div className="settings-page-content">
        <Button
          className="knowledge-config-back"
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" className="size-icon-sm" />
          {t('knowledge.backToLibrary')}
        </Button>
        <header className="settings-page-header">
          <h1>{t(base ? 'knowledge.configuration' : 'knowledge.create')}</h1>
          <p>{t(base ? 'knowledge.configurationHint' : 'knowledge.newConfigurationHint')}</p>
        </header>
        <form
          className="knowledge-config-form"
          aria-busy={pending}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={pending}>
            <legend className="sr-only">{t('knowledge.basicInformation')}</legend>
            <div className="knowledge-config-section-title">
              <Settings2 aria-hidden="true" className="size-icon-md" />
              <h2>{t('knowledge.basicInformation')}</h2>
            </div>
            <div className="knowledge-config-field">
              <div className="knowledge-config-label">
                <label htmlFor="knowledge-base-name">{t('knowledge.name')}</label>
                <p id="knowledge-name-hint">{t('knowledge.nameHint')}</p>
              </div>
              <Input
                id="knowledge-base-name"
                ref={nameInput}
                required
                maxLength={120}
                aria-describedby="knowledge-name-hint"
                placeholder={t('knowledge.namePlaceholder')}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="knowledge-config-field">
              <div className="knowledge-config-label">
                <label htmlFor="knowledge-base-purpose">{t('knowledge.purpose')}</label>
                <p id="knowledge-purpose-hint">{t('knowledge.purposeHint')}</p>
              </div>
              <textarea
                id="knowledge-base-purpose"
                maxLength={2000}
                rows={5}
                aria-describedby="knowledge-purpose-hint"
                placeholder={t('knowledge.purposePlaceholder')}
                value={purpose}
                onChange={(event) => setPurpose(event.target.value)}
              />
            </div>
          </fieldset>
          {error && (
            <p className="knowledge-error knowledge-config-error" role="alert">
              {t('knowledge.configurationFailed')}
            </p>
          )}
          <div className="knowledge-config-footer">
            <p>{t(base ? 'knowledge.editBaseHint' : 'knowledge.createHint')}</p>
            <div className="knowledge-actions">
              <Button type="button" variant="ghost" disabled={pending} onClick={onBack}>
                {t('knowledge.cancel')}
              </Button>
              <Button type="submit" disabled={pending || !name.trim()}>
                {t(pending ? 'knowledge.saving' : base ? 'knowledge.save' : 'knowledge.create')}
                {!base && !pending && <ArrowRight aria-hidden="true" className="size-icon-sm" />}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </section>
  );
}
