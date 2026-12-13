import type { CharacterLibraryStore } from '../../application/ports/character-library-store.ts';
import type { GameStore } from '../../application/ports/game-store.ts';
import { createPrivateModel } from '../../harness/core/private-model.ts';
import { getModel, getOffering } from '../../integrations/models/catalog';
import {
  createDrawGuessService,
  type GameCharacterSource,
  type GameModelGateway,
} from '../../application/games/draw-guess/match-service.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { GameModelSelection } from '../../shared/contracts/game-center.ts';
import type { MatchView } from '../../shared/games/draw-guess/view.ts';
import type { BackendModelContext } from '../../shared/protocol/backend';
import { createModelDriver, resolveCallCapabilities } from './model-driver';

/** 游戏中心的后台装配：角色库只读、默认模型、结构化调用。 */
export function createGameCenter(options: {
  store: GameStore & Pick<CharacterLibraryStore, 'listCharacters' | 'getCharacterRevision'>;
  resolveModelConnection: (selection?: GameModelSelection) => Promise<BackendModelContext | null>;
  modelFetch?: typeof fetch;
  emit: (view: MatchView) => void;
}) {
  const characters: GameCharacterSource = {
    async list() {
      const summaries = await options.store.listCharacters();
      return summaries
        .filter((item) => item.characterId !== BLANK_CHARACTER_ID)
        .map((item) => ({
          characterId: item.characterId,
          revision: item.revision,
          name: item.name,
          description: item.description.slice(0, 200),
          avatar: item.avatar?.kind === 'image' ? item.avatar.dataUrl : null,
        }));
    },
  };

  /** 指定的档案或模型解析不了（被删掉或改坏）时，退回当前聊天模型。 */
  async function connectionFor(selection?: GameModelSelection) {
    if (selection) {
      const chosen = await options.resolveModelConnection(selection).catch(() => null);
      if (chosen) return chosen;
    }
    return options.resolveModelConnection().catch(() => null);
  }

  const model: GameModelGateway = {
    async describe(selection) {
      const current = await connectionFor(selection);
      if (!current) return null;
      const capabilities = await resolveCallCapabilities(current.connection).catch(() => null);
      const offering = getOffering(current.connection.offeringId);
      const label = (offering && getModel(offering.modelId)?.name) ?? current.connection.offeringId;
      return { label, imageInput: capabilities?.imageInputSupported === true };
    },
    async request(input) {
      const current = await connectionFor(input.selection);
      if (!current) throw new Error('game-model-unavailable');
      const stored = await options.store.getCharacterRevision({
        characterId: input.character.characterId,
        revision: input.character.revision,
      });
      if (!stored) throw new Error('game-character-missing');
      // 角色设定作为系统提示继承；世界书不带入，游戏只需要人设和说话方式。
      const driver = await createModelDriver(
        { ...current.connection, nativeWebSearch: false },
        'off',
        options.modelFetch ? { fetch: options.modelFetch } : {},
        current.userProfile,
        undefined,
        undefined,
        {
          ...stored.runtime,
          worldbook: [],
          name: input.character.name,
          characterId: input.character.characterId,
        },
      );
      const privateModel = createPrivateModel(driver, input.signal, input.timeoutMs);
      const result = await privateModel.request(
        {
          inheritCharacter: true,
          prompt: input.prompt,
          outputSchema: input.outputSchema as never,
          ...(input.image ? { image: input.image } : {}),
        },
        input.signal,
      );
      return { value: result.value, usage: result.usage };
    },
  };

  return createDrawGuessService({
    store: options.store,
    characters,
    model,
    emit: options.emit,
    log: (message) => console.warn(message),
  });
}
