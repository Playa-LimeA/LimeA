import { useId } from 'react';
import type {
  CharacterLibraryApi,
  CharacterSummary,
  ConversationCharacter,
} from '../../../../shared/contracts/character-library';
import { ConversationCharacterUpgrade } from './conversation-character-upgrade';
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
  if (sessionId) {
    return binding ? (
      <ConversationCharacterUpgrade
        services={services}
        sessionId={sessionId}
        revision={binding.character.revision}
        latestRevision={binding.latestRevision}
        busy={busy}
        onRefresh={onRefresh}
      />
    ) : null;
  }
  return (
    <div className="conversation-character" data-draft>
      {characters.length > 0 && (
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
      <ConversationGreeting nickname={nickname} />
    </div>
  );
}
