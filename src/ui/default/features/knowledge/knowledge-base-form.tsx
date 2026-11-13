import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { KnowledgeBase } from '../../../../shared/contracts/knowledge';
import type { KnowledgeApi, KnowledgeReply } from '../../../../shared/contracts/knowledge-api';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';

export type KnowledgeBaseDraft = { name: string; purpose: string };
export function KnowledgeBaseForm({
  base,
  services,
  draft,
  onDraftChange,
  onSaved,
  onCancel,
  onSavingChange,
  disabled = false,
  autoFocus = false,
}: {
  base: KnowledgeBase | null;
  services: KnowledgeApi;
  draft: KnowledgeBaseDraft;
  onDraftChange(draft: KnowledgeBaseDraft): void;
  onSaved(reply: KnowledgeReply): void;
  onCancel(): void;
  onSavingChange?(saving: boolean): void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation('shell');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const saving = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) nameInput.current?.focus();
  }, [autoFocus]);
  async function save() {
    if (saving.current || disabled || !draft.name.trim()) return;
    saving.current = true;
    setPending(true);
    onSavingChange?.(true);
    setError(false);
    try {
      const reply = await services.knowledgeRequest(
        base
          ? {
              action: 'updateBase',
              baseId: base.baseId,
              name: draft.name.trim(),
              purpose: draft.purpose,
            }
          : { action: 'createBase', name: draft.name.trim(), purpose: draft.purpose },
      );
      onSaved(reply);
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setPending(false);
      onSavingChange?.(false);
    }
  }
  return (
    <form
      className="knowledge-config-form"
      aria-busy={pending}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={pending || disabled}>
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
            value={draft.name}
            onChange={(event) => onDraftChange({ ...draft, name: event.target.value })}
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
            value={draft.purpose}
            onChange={(event) => onDraftChange({ ...draft, purpose: event.target.value })}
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
          <Button
            type="button"
            variant="ghost"
            disabled={pending || disabled}
            onClick={() => {
              setError(false);
              onCancel();
            }}
          >
            {t('knowledge.cancel')}
          </Button>
          <Button type="submit" disabled={pending || disabled || !draft.name.trim()}>
            {t(pending ? 'knowledge.saving' : base ? 'knowledge.save' : 'knowledge.create')}
            {!base && !pending && <ArrowRight aria-hidden="true" className="size-icon-sm" />}
          </Button>
        </div>
      </div>
    </form>
  );
}
