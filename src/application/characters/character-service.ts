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
  loadBuiltin: () => Promise<Required<CharacterPromptSections>>;
}) {
  let builtin: Promise<Required<CharacterPromptSections>> | undefined;
  const getBuiltin = () => {
    builtin ??= options.loadBuiltin().catch((error: unknown) => {
      builtin = undefined;
      throw error;
    });
    return builtin;
  };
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
      const [state, preset] = await Promise.all([current(), getBuiltin()]);
      return { state, builtin: preset };
    },
    async save(raw: SaveCharacterSettingsInput): Promise<CharacterSettingsView> {
      const input = saveCharacterSettingsSchema.parse(raw);
      const preset = await getBuiltin();
      const { expectedRevision, ...fields } = input;
      const state = await options.store.saveCharacterState({
        expectedRevision,
        state: {
          ...fields,
          avatar: fields.avatar === undefined ? (await current()).avatar : fields.avatar,
          revision: expectedRevision + 1,
        },
      });
      return { state, builtin: preset };
    },
    async prompts(): Promise<CharacterPromptSections> {
      const state = await current();
      if (state.mode === 'none') return {};
      if (state.mode === 'limia') return structuredClone(await getBuiltin());
      const soul = state.soul.trim();
      const voiceExamples = state.voiceExamples.trim();
      return {
        ...(soul ? { soul } : {}),
        ...(voiceExamples ? { voiceExamples } : {}),
      };
    },
  };
}
