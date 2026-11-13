import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { KnowledgeApi, KnowledgeReply } from '../../../../shared/contracts/knowledge-api';
import { Button } from '../../components/ui/button';
import { KnowledgeBaseForm } from './knowledge-base-form';

export function KnowledgeBaseConfiguration({
  services,
  onBack,
  onSaved,
}: {
  services: KnowledgeApi;
  onBack(): void;
  onSaved(reply: KnowledgeReply): void;
}) {
  const { t } = useTranslation('shell');
  const [draft, setDraft] = useState({ name: '', purpose: '' });
  const [pending, setPending] = useState(false);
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
          <h1>{t('knowledge.create')}</h1>
          <p>{t('knowledge.newConfigurationHint')}</p>
        </header>
        <KnowledgeBaseForm
          base={null}
          services={services}
          draft={draft}
          onDraftChange={setDraft}
          onCancel={onBack}
          onSaved={onSaved}
          onSavingChange={setPending}
          autoFocus
        />
      </div>
    </section>
  );
}
