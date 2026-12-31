import type { CharacterLibraryStore } from '../../application/ports/character-library-store.ts';
import type { GameStore } from '../../application/ports/game-store.ts';
import { createPrivateModel } from '../../harness/core/private-model.ts';
import { resolveEffectiveModelInfo } from '../../integrations/models/effective-model.ts';
import { getModelReasoningControls } from '../../shared/models/model-reasoning.ts';
import { createDrawGuessService } from '../../application/games/draw-guess/match-service.ts';
import { createUndercoverService } from '../../application/games/undercover/match-service.ts';
import { createWerewolfService } from '../../application/games/werewolf/match-service.ts';
import { createWorldService } from '../../application/games/limea-world/service.ts';
import { createBluffTavernService } from '../../application/games/bluff-tavern/match-service.ts';
import {
  createMysteryScriptService,
  type ScriptLibraryPort,
} from '../../application/games/mystery-script/match-service.ts';
import { createGameRouter } from '../../application/games/kernel/game-router.ts';
import {
  createGameSpeech,
  type GameSpeechPort,
} from '../../application/games/kernel/game-speech.ts';
import type {
  GameCharacterSource,
  GameModelGateway,
} from '../../application/games/kernel/model-calls.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { GameCenterEvent, GameModelSelection } from '../../shared/contracts/game-center.ts';
import type { BackendModelContext } from '../../shared/protocol/backend.ts';
import { startAiWarsCompanion } from './ai-wars-companion.ts';
import { withGameReplyPreview } from './game-reply-preview.ts';
import { withGameReplyTools } from './game-reply-tools.ts';
import { createModelDriver, resolveCallCapabilities } from './model-driver.ts';

/** 游戏中心的后台装配：角色库只读、默认模型、结构化调用与按游戏分流。 */
export function createGameCenter(options: {
  store: GameStore & Pick<CharacterLibraryStore, 'listCharacters' | 'getCharacterRevision'>;
  resolveModelConnection: (selection?: GameModelSelection) => Promise<BackendModelContext | null>;
  modelFetch?: typeof fetch;
  emit: (event: GameCenterEvent) => void;
  /** 语音服务；在语音服务创建后才可用，所以按需读取。 */
  speech?: () => GameSpeechPort | undefined;
  /** 剧本杀剧本库；不提供时剧本杀不可用。 */
  scriptLibrary?: ScriptLibraryPort;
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
          portrait: item.cover ?? null,
        }));
    },
  };

  /** 指定的档案或模型解析不了（被删掉或改坏）时，退回当前聊天模型。 */
  async function connectionFor(selection?: GameModelSelection, strict = false) {
    if (strict && !selection) return null;
    if (selection) {
      const chosen = await options.resolveModelConnection(selection).catch(() => null);
      if (chosen || strict) return chosen;
    }
    return options.resolveModelConnection().catch(() => null);
  }

  /**
   * 游戏里的每次调用只要一句短话，用模型能选的最轻推理档：能关就关，不能关就用最低档。
   * 传一个模型不支持的档位会退回模型默认档（通常是 high），一句发言就要想十几秒。
   */
  function lightestReasoning(connection: BackendModelContext['connection']): string {
    const effective = resolveEffectiveModelInfo(connection);
    const controls = getModelReasoningControls(
      effective.catalogReasoning,
      connection.protocol ?? 'chat-completions',
      connection.reasoningOverride,
      connection.baseURL,
    );
    return (
      ['off', 'none', 'minimal', 'low'].find((level) => controls.levels.includes(level)) ?? 'off'
    );
  }

  const model: GameModelGateway = {
    async describe(selection, strict) {
      const current = await connectionFor(selection, strict);
      if (!current) return null;
      const capabilities = await resolveCallCapabilities(current.connection).catch(() => null);
      const effective = resolveEffectiveModelInfo(current.connection);
      return {
        label: effective.displayName,
        imageInput: capabilities?.imageInputSupported === true,
      };
    },
    async journeyLine({ selection, prompt, signal, timeoutMs }) {
      const current = await connectionFor(selection, true);
      if (!current) throw new Error('game-model-unavailable');
      signal.throwIfAborted();
      const driver = await createModelDriver(
        { ...current.connection, nativeWebSearch: false },
        lightestReasoning(current.connection),
        options.modelFetch ? { fetch: options.modelFetch } : {},
        current.userProfile,
      );
      let text = '';
      let finished = false;
      for await (const event of driver.stream({
        messages: [{ role: 'user', content: prompt }],
        signal,
        timeoutMs,
        privateTask: { inheritCharacter: false },
        allowToolCalls: false,
        exclusiveTools: true,
      })) {
        signal.throwIfAborted();
        if (event.type === 'text-delta') text += event.delta;
        if (event.type === 'finish') finished = event.finishReason === 'stop';
        if (
          text.length > 512 ||
          event.type === 'tool-call' ||
          event.type === 'error' ||
          event.type === 'aborted'
        )
          return '';
      }
      return finished && !signal.aborted ? text : '';
    },
    async request(input) {
      const current = await connectionFor(input.selection, input.strictSelection);
      if (!current) throw new Error('game-model-unavailable');
      let characterRuntime:
        | ({
            worldbook: never[];
            name: string;
            characterId: string;
          } & Record<string, unknown>)
        | undefined;
      if (input.character) {
        const stored = await options.store.getCharacterRevision({
          characterId: input.character.characterId,
          revision: input.character.revision,
        });
        if (!stored) throw new Error('game-character-missing');
        // 角色设定作为系统提示继承；世界书不带入，游戏只需要人设和说话方式。
        characterRuntime = {
          ...stored.runtime,
          worldbook: [],
          name: input.character.name,
          characterId: input.character.characterId,
        };
      }
      const driver = await createModelDriver(
        { ...current.connection, nativeWebSearch: false },
        input.reasoning === 'model-default' ? undefined : lightestReasoning(current.connection),
        options.modelFetch ? { fetch: options.modelFetch } : {},
        current.userProfile,
        undefined,
        undefined,
        characterRuntime as Parameters<typeof createModelDriver>[6],
      );
      const observed = input.onReplyPreview
        ? withGameReplyPreview(driver, input.onReplyPreview)
        : driver;
      const privateModel = createPrivateModel(
        withGameReplyTools(observed, input),
        input.signal,
        input.timeoutMs,
        {
          ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {}),
          ...(input.singleAttempt ? { singleAttempt: true } : {}),
        },
      );
      const result = await privateModel.request(
        {
          inheritCharacter: Boolean(input.character),
          prompt: input.prompt,
          outputSchema: input.outputSchema as never,
          ...(input.image ? { image: input.image } : {}),
        },
        input.signal,
      );
      return { value: result.value, usage: result.usage };
    },
  };

  const log = (message: string) => console.warn(message);
  const speechPort: GameSpeechPort = {
    library: () => required().library(),
    start: (input) => required().start(input),
    cancel: (requestId) => required().cancel(requestId),
    audio: (cacheKey) => required().audio(cacheKey),
  };
  function required(): GameSpeechPort {
    const port = options.speech?.();
    if (!port) throw new Error('speech-unavailable');
    return port;
  }
  const speech = createGameSpeech({
    port: speechPort,
    emit: (event) => options.emit({ type: 'speech', event }),
  });
  const drawGuess = createDrawGuessService({
    store: options.store,
    characters,
    model,
    emit: (view) => options.emit({ type: 'match', game: 'draw-guess', view }),
    log,
  });
  const undercover = createUndercoverService({
    store: options.store,
    characters,
    model,
    emit: (view) => options.emit({ type: 'match', game: 'undercover', view }),
    log,
    speech,
  });
  const bluffTavern = createBluffTavernService({
    store: options.store,
    characters,
    model,
    emit: (view) => options.emit({ type: 'match', game: 'bluff-tavern', view }),
    log,
    speech,
  });

  const mysteryScript = options.scriptLibrary
    ? createMysteryScriptService({
        store: options.store,
        characters,
        model,
        library: options.scriptLibrary,
        emit: (view) => options.emit({ type: 'match', game: 'mystery-script', view }),
        log,
        speech,
      })
    : undefined;

  const router = createGameRouter({
    store: options.store,
    characters,
    model,
    speech,
    games: {
      'limea-world': createWorldService({
        store: options.store,
        characters,
        model,
        emit: (view) => options.emit({ type: 'match', game: 'limea-world', view }),
        log,
      }),
      'draw-guess': drawGuess,
      undercover,
      werewolf: createWerewolfService({
        store: options.store,
        characters,
        model,
        emit: (view) => options.emit({ type: 'match', game: 'werewolf', view }),
        log,
      }),
      'bluff-tavern': bluffTavern,
      ...(mysteryScript ? { 'mystery-script': mysteryScript } : {}),
    },
  });
  /** 语音服务的事件先交给这里：游戏中心发起的请求改推给游戏中心窗口，返回 true。 */
  return Object.assign(router, {
    routeSpeechEvent: speech.route,
    startCompanion: (directory: string) =>
      startAiWarsCompanion(directory, characters, model, speechPort),
  });
}
