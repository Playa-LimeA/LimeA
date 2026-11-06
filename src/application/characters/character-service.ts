import type { CharacterStore } from '../ports/character-store.ts';
import {
  characterStateSchema,
  saveCharacterSettingsSchema,
  type CharacterPromptSections,
  type CharacterSettingsView,
  type SaveCharacterSettingsInput,
} from '../../shared/contracts/characters.ts';

export function createCharacterService(options: {
  store: CharacterStore;
  loadLegacy: () => Promise<CharacterPromptSections>;
}) {
  const current = async () => {
    const saved = await options.store.getCharacterState();
    if (saved) return saved;
    const legacy = await options.loadLegacy();
    return characterStateSchema.parse({
      revision: 0,
      mode: legacy.soul || legacy.voiceExamples ? 'custom' : 'none',
      soul: legacy.soul ?? '',
      voiceExamples: legacy.voiceExamples ?? '',
    });
  };
  return {
    async settings(): Promise<CharacterSettingsView> {
      return { state: await current(), builtin: { soul: '', voiceExamples: '' } };
    },
    async save(raw: SaveCharacterSettingsInput): Promise<CharacterSettingsView> {
      const input = saveCharacterSettingsSchema.parse(raw);
      const { expectedRevision, ...fields } = input;
      const state = await options.store.saveCharacterState({
        expectedRevision,
        state: {
          ...fields,
          avatar: fields.avatar === undefined ? (await current()).avatar : fields.avatar,
          revision: expectedRevision + 1,
        },
      });
      return { state, builtin: { soul: '', voiceExamples: '' } };
    },
    async prompts(): Promise<CharacterPromptSections> {
      const state = await current();
      if (state.mode === 'none') return {};
      const soul = state.soul.trim();
      const voiceExamples = state.voiceExamples.trim();
      return {
        ...(soul ? { soul } : {}),
        ...(voiceExamples ? { voiceExamples } : {}),
      };
    },
  };
}
