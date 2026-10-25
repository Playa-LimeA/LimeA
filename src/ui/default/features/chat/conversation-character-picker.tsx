import { useId, useState } from 'react';
import type {
  CharacterLibraryApi,
  CharacterSummary,
  ConversationCharacter,
} from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { CharacterCarousel } from './character-carousel';
import { ConversationGreeting } from './conversation-greeting';

export function ConversationCharacterPicker({
  services,
  sessionId,
  characters,
  selectedId,
  nickname,
  binding,
  busy,
  onSelect,
  onRefresh,
}: {
  services: CharacterLibraryApi;
  sessionId: string | null;
  characters: CharacterSummary[];
  selectedId: string;
  nickname: string;
  binding: ConversationCharacter | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const pickerId = useId();
  const [upgrading, setUpgrading] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="conversation-character" data-draft={!sessionId}>
      {sessionId && (
        <>
          <span>
            {binding
              ? `${binding.character.name} · 修订 ${binding.character.revision}`
              : '读取会话角色…'}
          </span>
          <span>此会话已绑定角色</span>
          {binding && binding.activatedEntryIds.length > 0 && (
            <span>世界书已激活 {binding.activatedEntryIds.length} 条</span>
          )}
          {binding && binding.latestRevision > binding.character.revision && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || upgrading}
              onClick={() => {
                setUpgrading(true);
                setError('');
                void services
                  .characterLibrary({
                    type: 'upgrade',
                    sessionId,
                    expectedRevision: binding.character.revision,
                  })
                  .then(onRefresh)
                  .catch((cause) => setError(String(cause)))
                  .finally(() => setUpgrading(false));
              }}
            >
              升级至修订 {binding.latestRevision}
            </Button>
          )}
        </>
      )}
      {error && <span role="alert">{error}</span>}
      {!sessionId && characters.length > 0 && (
        <div className="conversation-character-picker">
          <CharacterCarousel
            id={pickerId}
            characters={characters}
            selectedId={selectedId}
            disabled={busy}
            onSelect={(id) => {
              if (busy) return;
              onSelect(id);
            }}
          />
        </div>
      )}
      {!sessionId && <ConversationGreeting nickname={nickname} />}
    </div>
  );
}
