import { useState } from 'react';
import type {
  CharacterLibraryApi,
  CharacterSummary,
  ConversationCharacter,
} from '../../../../shared/contracts/character-library';
import { CharacterTile } from '../settings/character-library-page';
import { Button } from '../../components/ui/button';

export function ConversationCharacterPicker({
  services,
  sessionId,
  characters,
  selectedId,
  binding,
  busy,
  onSelect,
  onRefresh,
}: {
  services: CharacterLibraryApi;
  sessionId: string | null;
  characters: CharacterSummary[];
  selectedId: string;
  binding: ConversationCharacter | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [error, setError] = useState('');
  const selected = binding?.character ?? characters.find((c) => c.characterId === selectedId);
  return (
    <div className="conversation-character">
      {sessionId ? (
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
      ) : (
        <>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            角色：{selected?.name ?? '空白助手'}
          </Button>
          <span>发送首条消息后绑定</span>
        </>
      )}
      {error && <span role="alert">{error}</span>}
      {!sessionId && open && (
        <div className="conversation-character-picker">
          <div className="character-library-grid">
            {characters.map((character) => (
              <CharacterTile
                key={character.characterId}
                character={character}
                selected={selectedId === character.characterId}
                onClick={() => {
                  onSelect(character.characterId);
                  setOpen(false);
                }}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
