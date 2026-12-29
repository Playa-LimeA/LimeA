import { worldCatalog, worldPackVersion } from './pack';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  GameCharacterOption,
  GameModelProfileOption,
  GameModelSelection,
} from '../../../../../../shared/contracts/game-center';
import type {
  Assignment,
  Command,
  Opening,
  WorldRequest,
  WorldSummary,
  WorldView,
} from '../../../../../../shared/games/limea-world/world';
import type { GamePageProps } from '../../game-registry';
import { usePauseOnLeave } from '../use-pause-on-leave';

export function useWorld({ services, resumeMatchId }: GamePageProps) {
  const [cards, setCards] = useState<GameCharacterOption[]>([]);
  const [profiles, setProfiles] = useState<GameModelProfileOption[]>([]);
  const [modelError, setModelError] = useState(false);
  const [saves, setSaves] = useState<WorldSummary[]>([]);
  const [world, setWorld] = useState<WorldView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const current = useRef<string | null>(null);
  const locked = useRef(false);
  const mounted = useRef(true);
  const refreshModels = useCallback(async () => {
    try {
      const result = await services.gameCenterRequest({ op: 'character-models' });
      if (!mounted.current || result.op !== 'character-models') return;
      setProfiles(result.profiles);
      setModelError(false);
    } catch {
      if (mounted.current) setModelError(true);
    }
  }, [services]);
  const request = useCallback(
    (input: WorldRequest) =>
      services.gameCenterRequest({
        op: 'game',
        game: 'limea-world',
        input:
          input.op === 'create-match' || input.op === 'resume'
            ? { ...input, webCatalog: worldCatalog() }
            : input,
      }),
    [services],
  );
  const refresh = useCallback(async () => {
    const answer = await request({ op: 'list-matches' });
    if (answer.op === 'list-matches' && answer.game === 'limea-world') {
      setSaves(answer.matches);
      return answer.matches;
    }
    return [];
  }, [request]);
  const receive = useCallback((incoming: WorldView) => {
    if (current.current !== incoming.id) return;
    setWorld((prev) => {
      if (prev?.id !== incoming.id) return incoming;
      if (prev.sequence !== incoming.sequence)
        return prev.sequence > incoming.sequence ? prev : incoming;
      // 推送可能比发送动作的响应先到。纠正后正文可能更短，不能按字数排序。
      return (prev.task?.preview?.revision ?? 0) > (incoming.task?.preview?.revision ?? 0)
        ? prev
        : incoming;
    });
  }, []);
  const pause = useCallback(async () => {
    const matchId = current.current;
    if (matchId) await request({ op: 'pause', matchId });
  }, [request]);
  usePauseOnLeave(() => {
    void pause().catch(() => undefined);
  });
  const transact = useCallback(
    async (input: WorldRequest) => {
      if (locked.current) return false;
      locked.current = true;
      setBusy(true);
      setError(false);
      try {
        const answer = await request(input);
        if (answer.op !== 'match' || answer.game !== 'limea-world')
          throw new Error('game-invalid-request');
        if (!mounted.current) {
          await request({ op: 'pause', matchId: answer.view.id });
          return false;
        }
        current.current = answer.view.id;
        receive(answer.view);
        return true;
      } catch {
        setError(true);
        if (input.op === 'act') {
          const result = await request({ op: 'get-match', matchId: input.matchId }).catch(
            () => null,
          );
          if (result?.op === 'match' && result.game === 'limea-world') receive(result.view);
        }
        return false;
      } finally {
        locked.current = false;
        setBusy(false);
      }
    },
    [receive, request],
  );
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    const off = services.onGameCenterEvent((e) => {
      if (e.type === 'match' && e.game === 'limea-world') receive(e.view);
    });
    void services
      .gameCenterRequest({ op: 'list-characters' })
      .then((a) => {
        if (!cancelled && a.op === 'list-characters') setCards(a.characters);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    void refresh()
      .then(async (saves) => {
        const version = saves.find((item) => item.id === resumeMatchId)?.packVersion;
        if (!cancelled && resumeMatchId && (!version || version === worldPackVersion()))
          await transact({ op: 'resume', matchId: resumeMatchId });
      })
      .catch(() => {
        if (!cancelled) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      mounted.current = false;
      off();
    };
  }, [receive, refresh, services, resumeMatchId, transact]);
  async function leave() {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    try {
      await pause();
      current.current = null;
      setWorld(undefined);
      await refresh();
      return true;
    } catch {
      setError(true);
      return false;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return {
    world,
    cards,
    profiles,
    modelError,
    refreshModels,
    busy,
    error,
    loading,
    saves,
    leave,
    dismiss: () => setError(false),
    create: (
      company: string,
      assignments: Assignment[],
      worldModel: GameModelSelection | null,
      callLimit: number | null,
      speechCallLimit: number,
      opening: Opening,
    ) =>
      transact({
        op: 'create-match',
        market: 'director',
        opening,
        callLimit,
        speechCallLimit,
        company,
        assignments,
        ...(worldModel ? { worldModel } : {}),
      }),
    resume: (matchId: string) => transact({ op: 'resume', matchId }),
    act: (command: Command) =>
      world
        ? transact({
            op: 'act',
            matchId: world.id,
            clientActionId: crypto.randomUUID(),
            sequence: world.sequence,
            command,
          })
        : Promise.resolve(false),
  };
}
export type Client = ReturnType<typeof useWorld>;
