import type { GameMatchRecord, GameStore } from '../../ports/game-store.ts';
import type {
  GameCenterRequest,
  GameCenterResponse,
  GameHomeSummary,
  GameMatchSummary,
} from '../../../shared/contracts/game-center.ts';
import { createJourneyCompanions } from '../compute-journey/companions.ts';
import type { GameSpeech } from './game-speech.ts';
import { GameCenterError, type GameCharacterSource, type GameModelGateway } from './model-calls.ts';

/** 游戏中心请求分流：共用请求集中处理，对局请求按 game 路由到各自服务，主屏汇总合并已接入游戏。 */

const COMPANIONS_SHOWN = 5;

export type RoutedGameKey = Extract<GameCenterRequest, { op: 'game' }>['game'];

export interface RoutedGameService<TInput = unknown> {
  request(input: TInput): Promise<GameCenterResponse>;
  summary(record: GameMatchRecord): GameMatchSummary;
  supportsMatch?(record: GameMatchRecord): boolean;
  pauseAll(): Promise<void>;
  recover(matchIds?: readonly string[]): Promise<void>;
  close(): void;
}

export function createGameRouter(options: {
  store: GameStore;
  characters: GameCharacterSource;
  model: GameModelGateway;
  games: {
    [K in RoutedGameKey]?: RoutedGameService<
      Extract<GameCenterRequest, { op: 'game'; game: K }>['input']
    >;
  };
  /** 朗读通道；不提供时朗读相关请求返回不可用。 */
  speech?: GameSpeech;
  /** 参与主屏小组件汇总的游戏列表；默认汇总全部已注册游戏。 */
  summaryGames?: readonly NonNullable<GameHomeSummary['resume']>['game'][];
}) {
  const journey = createJourneyCompanions(options.model);
  const gameKeys = Object.keys(options.games) as RoutedGameKey[];
  const summaryGames =
    options.summaryGames ?? (gameKeys as readonly NonNullable<GameHomeSummary['resume']>['game'][]);

  async function homeSummary(): Promise<GameHomeSummary> {
    const lists = await Promise.all(
      summaryGames.map((game) => options.store.listGameMatches({ game, limit: 100 })),
    );
    const records = lists
      .flat()
      .filter(
        (record) => options.games[record.game as RoutedGameKey]?.supportsMatch?.(record) !== false,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const unfinished = records.find(
      (record) => record.status === 'paused' || record.status === 'active',
    );
    const library = await options.characters.list().catch(() => []);
    const seen = new Map<string, { name: string; matches: number }>();
    for (const record of records)
      for (const seat of record.seats) {
        if (seat.kind !== 'character' || !seat.characterId) continue;
        const entry = seen.get(seat.characterId) ?? { name: seat.displayName, matches: 0 };
        entry.matches += 1;
        seen.set(seat.characterId, entry);
      }
    const companions = [...seen.entries()]
      .slice(0, COMPANIONS_SHOWN)
      .map(([characterId, entry]) => {
        const current = library.find((item) => item.characterId === characterId);
        return {
          characterId,
          name: current?.name ?? entry.name,
          avatar: current?.avatar ?? null,
          matches: entry.matches,
        };
      });
    const unfinishedGame = unfinished?.game as
      NonNullable<GameHomeSummary['resume']>['game'] | undefined;
    const unfinishedService = unfinishedGame ? options.games[unfinishedGame] : undefined;
    return {
      resume:
        unfinished && unfinishedGame && unfinishedService
          ? { ...unfinishedService.summary(unfinished), game: unfinishedGame }
          : null,
      companions,
      companionCount: seen.size,
    };
  }

  async function request(input: GameCenterRequest): Promise<GameCenterResponse> {
    switch (input.op) {
      case 'ai-wars-decks': {
        const { requestDecks } = await import('../ai-wars/decks.ts');
        return requestDecks(options.store, input.input);
      }
      case 'journey-decision':
        return journey.decide(input);
      case 'journey-comment':
        return journey.comment(input);
      case 'journey-cancel':
        journey.cancel(input.requestId);
        return { op: 'journey-cancelled' };
      case 'list-characters': {
        const characters = await options.characters.list();
        return {
          op: 'list-characters',
          characters: characters.map(({ revision: _revision, ...item }) => item),
        };
      }
      case 'game-pack-source':
      case 'game-pack-manage':
      case 'game-pack-download':
      case 'game-pack-import':
      case 'game-pack-read':
      case 'game-pack-cancel':
      case 'user-identity':
      case 'character-models':
      case 'set-character-model':
      case 'set-narrator-voice':
        // 由主进程直接回答，不会转到这里。
        throw new GameCenterError('game-invalid-request');
      case 'home-summary':
        return { op: 'home-summary', ...(await homeSummary()) };
      case 'describe-model':
        return { op: 'describe-model', model: await options.model.describe() };
      case 'speech-voices': {
        // 只回答游戏中心角色列表里的角色，不接受窗口指定任意角色。
        const characters = await options.characters.list().catch(() => []);
        const result: { enabled: boolean; voices: Record<string, string | null> } = options.speech
          ? await options.speech.voices(characters.map((item) => item.characterId))
          : { enabled: false, voices: {} };
        return { op: 'speech-voices', ...result };
      }
      case 'stop-speech':
        await options.speech?.stop(input.requestId);
        return { op: 'speech-stopped' };
      case 'speech-audio': {
        if (!options.speech) throw new GameCenterError('game-speech-unavailable');
        return { op: 'speech-audio', ...(await options.speech.audio(input.requestId)) };
      }
      case 'game': {
        const service = options.games[input.game] as RoutedGameService<unknown> | undefined;
        if (!service) throw new GameCenterError('game-invalid-request');
        return service.request(input.input);
      }
    }
  }

  return {
    request,
    async pauseAll(): Promise<void> {
      journey.stop();
      await options.speech?.stopAll();
      for (const key of gameKeys) await options.games[key]?.pauseAll();
    },
    async recover(): Promise<void> {
      const { matchIds } = await options.store.recoverGameMatches();
      for (const key of gameKeys) await options.games[key]?.recover(matchIds);
    },
    close(): void {
      journey.stop();
      void options.speech?.stopAll();
      for (const key of gameKeys) options.games[key]?.close();
    },
  };
}

export type GameRouter = ReturnType<typeof createGameRouter>;
