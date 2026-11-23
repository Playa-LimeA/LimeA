import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';

export function ConversationCharacterUpgrade({
  services,
  sessionId,
  revision,
  latestRevision,
  busy,
  onRefresh,
}: {
  services: CharacterLibraryApi;
  sessionId: string;
  revision: number;
  latestRevision: number;
  busy: boolean;
  onRefresh: () => void | Promise<void>;
}) {
  const { t } = useTranslation('shell');
  const [upgrading, setUpgrading] = useState(false);
  const [error, setError] = useState('');
  if (latestRevision <= revision) return null;
  async function upgrade() {
    setUpgrading(true);
    setError('');
    try {
      await services.characterLibrary({ type: 'upgrade', sessionId, expectedRevision: revision });
      await onRefresh();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setUpgrading(false);
    }
  }
  return (
    <div className="conversation-character" data-draft={false}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy || upgrading}
        onClick={() => void upgrade()}
      >
        {t('chat.upgradeCharacterRevision', { revision: latestRevision })}
      </Button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
