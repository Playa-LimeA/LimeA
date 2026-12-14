import { Play } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasDocument } from '@limea/plugin-api/canvas';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import type {
  GameCenterErrorCode,
  GameCharacterModels,
  GameCharacterOption,
  GameModelInfo,
  GameUserIdentity,
} from '../../../../../../shared/contracts/game-center';
import type {
  DrawGuessWordBankSummary,
  MatchSummary,
  MatchView,
} from '../../../../../../shared/games/draw-guess/view';
import type { GamePageProps } from '../../game-registry';
import { readDrawGuessPrefs, writeDrawGuessPrefs } from '../../draw-guess-prefs';
import { usePauseOnLeave } from '../use-pause-on-leave';
import { drawGuessCues, type DrawGuessCueState } from '../../audio/audio-cues';
import { useGameAudio, useGameMusic } from '../../audio/audio-context';
import { ChainScreen } from './chain/chain-screen';
import { RevealScreen } from './chain/reveal-screen';
import { renderSegmentsToDataUrl, toSnapshot } from './stroke-player';
import { Lobby, SEAT_COLORS, USER_COLOR, type LobbySetup } from './lobby';
import { errorCode, useElapsed, useMatch } from './match-client';
import type { PlayerFace } from './players';
import { Results } from './results';
import { RoundScreen, type SnapshotSource } from './round-screen';
import './draw-guess.css';

/** 你画我猜：开局页 → 对局 → 结算。对局状态全部来自后台，界面只负责展示和截图。 */
const SETUP_KEY = 'limea.gameCenter.drawGuess.setup';

/** 上次开局时的设置：入座的角色、每人画几次、吐槽档位；时长与题库与游戏中心设置共用。 */
function readSetup(): LobbySetup | undefined {
  const prefs = readDrawGuessPrefs();
  try {
    const parsed = JSON.parse(
      localStorage.getItem(SETUP_KEY) ?? 'null',
    ) as Partial<LobbySetup> | null;
    if (!parsed || typeof parsed !== 'object') return undefined;
    const selected = Array.isArray(parsed.selected)
      ? parsed.selected.filter((id): id is string => typeof id === 'string').slice(0, 5)
      : [];
    const drawsEach = parsed.drawsEach === 2 ? 2 : 1;
    const mode = parsed.mode === 'chain' ? 'chain' : 'classic';
    const banter = [0, 1, 2, 3].includes(parsed.banter as number)
      ? (parsed.banter as LobbySetup['banter'])
      : 2;
    return {
      selected,
      drawsEach,
      mode,
      banter,
      roundSeconds: prefs.roundSeconds,
      wordBankId: prefs.wordBankId,
    };
  } catch {
    return undefined;
  }
}

function rememberSetup(setup: LobbySetup) {
  writeDrawGuessPrefs({
    roundSeconds: setup.roundSeconds,
    wordBankId: setup.wordBankId,
  });
  try {
    localStorage.setItem(
      SETUP_KEY,
      JSON.stringify({
        selected: setup.selected,
        drawsEach: setup.drawsEach,
        mode: setup.mode,
        banter: setup.banter,
      }),
    );
  } catch {
    // 存储不可用时本次仍按内存里的设置开局。
  }
}

export default function DrawGuessGame({ onExit, services, resumeMatchId }: GamePageProps) {
  useGameMusic('draw-guess');
  const [characters, setCharacters] = useState<GameCharacterOption[]>();
  const [model, setModel] = useState<GameModelInfo | null>();
  const [user, setUser] = useState<GameUserIdentity>();
  const [characterModels, setCharacterModels] = useState<GameCharacterModels>();
  const [wordBanks, setWordBanks] = useState<DrawGuessWordBankSummary[]>([]);
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const savedSetup = useRef(readSetup());
  const [setup, setSetupState] = useState<LobbySetup>(() => {
    const prefs = readDrawGuessPrefs();
    return (
      savedSetup.current ?? {
        selected: [],
        drawsEach: 1,
        mode: 'classic',
        banter: 2,
        roundSeconds: prefs.roundSeconds,
        wordBankId: prefs.wordBankId,
      }
    );
  });
  const setSetup = useCallback((next: LobbySetup) => {
    setSetupState(next);
    rememberSetup(next);
  }, []);
  const [match, setMatch] = useState<MatchView>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<GameCenterErrorCode>();

  const loadLobby = useCallback(async () => {
    const [list, described, saved, identity, assigned, banks] = await Promise.all([
      services.gameCenterRequest({ op: 'list-characters' }),
      services.gameCenterRequest({ op: 'describe-model' }),
      services.gameCenterRequest({ op: 'game', game: 'draw-guess', input: { op: 'list-matches' } }),
      services.gameCenterRequest({ op: 'user-identity' }),
      services.gameCenterRequest({ op: 'character-models' }),
      services.gameCenterRequest({
        op: 'game',
        game: 'draw-guess',
        input: { op: 'list-word-banks' },
      }),
    ]).catch((failure: unknown) => {
      setError(errorCode(failure));
      return [];
    });
    if (list?.op === 'list-characters') {
      setCharacters(list.characters);
      // 上次的角色里已经删掉的不再入座；第一次玩时默认请前两位。
      const available = new Set(list.characters.map((item) => item.characterId));
      setSetupState((current) => {
        const kept = current.selected.filter((id) => available.has(id));
        if (kept.length > 0 || savedSetup.current) return { ...current, selected: kept };
        return {
          ...current,
          selected: list.characters.slice(0, 2).map((item) => item.characterId),
        };
      });
    }
    if (described?.op === 'describe-model') setModel(described.model);
    if (saved?.op === 'list-matches' && saved.game === 'draw-guess') setMatches(saved.matches);
    if (identity?.op === 'user-identity') setUser(identity.user);
    if (assigned?.op === 'character-models') setCharacterModels(assigned);
    if (banks?.op === 'word-banks' && banks.game === 'draw-guess') {
      const prefs = readDrawGuessPrefs();
      setWordBanks(banks.banks);
      const validBankId =
        prefs.wordBankId && banks.banks.some((item) => item.bankId === prefs.wordBankId)
          ? prefs.wordBankId
          : null;
      if (prefs.wordBankId !== validBankId) {
        writeDrawGuessPrefs({ roundSeconds: prefs.roundSeconds, wordBankId: validBankId });
      }
      setSetupState((current) => ({
        ...current,
        roundSeconds: prefs.roundSeconds,
        wordBankId: validBankId,
      }));
    }
  }, [services]);

  useEffect(() => {
    void loadLobby();
  }, [loadLobby]);

  // 从主屏“继续游戏”进来：直接接着那一局。
  const resumed = useRef(false);
  useEffect(() => {
    if (!resumeMatchId || resumed.current) return;
    resumed.current = true;
    void resume(resumeMatchId);
    // resume 只依赖 services，进入时执行一次即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeMatchId]);

  const start = async () => {
    rememberSetup(setup);
    setStarting(true);
    setError(undefined);
    try {
      const response = await services.gameCenterRequest({
        op: 'game',
        game: 'draw-guess',
        input: {
          op: 'create-match',
          characterIds: setup.selected,
          drawsEach: setup.drawsEach,
          mode: setup.mode,
          banter: setup.banter,
          roundSeconds: setup.roundSeconds,
          ...(setup.wordBankId ? { wordBankId: setup.wordBankId } : {}),
        },
      });
      if (response.op === 'match' && response.game === 'draw-guess') setMatch(response.view);
    } catch (failure) {
      setError(errorCode(failure));
    } finally {
      setStarting(false);
    }
  };

  const resume = async (matchId: string) => {
    setError(undefined);
    try {
      const response = await services.gameCenterRequest({
        op: 'game',
        game: 'draw-guess',
        input: { op: 'resume', matchId },
      });
      if (response.op === 'match' && response.game === 'draw-guess') setMatch(response.view);
    } catch (failure) {
      setError(errorCode(failure));
    }
  };

  return (
    <div className="draw-guess">
      {match ? (
        <Match
          characters={characters ?? []}
          user={user}
          initial={match}
          key={match.id}
          onExit={onExit}
          onLobby={() => {
            setMatch(undefined);
            void loadLobby();
          }}
          services={services}
        />
      ) : (
        <Lobby
          characterModels={characterModels}
          characters={characters}
          user={user}
          error={error}
          matches={matches}
          model={model}
          onResume={(id) => void resume(id)}
          onSetup={setSetup}
          onStart={() => void start()}
          setup={setup}
          starting={starting}
          wordBanks={wordBanks}
        />
      )}
    </div>
  );
}

function Match({
  services,
  initial,
  characters,
  user,
  onExit,
  onLobby,
}: {
  services: DesktopApi;
  initial: MatchView;
  characters: GameCharacterOption[];
  user: GameUserIdentity | undefined;
  onExit: () => void;
  onLobby: () => void;
}) {
  const { t } = useTranslation('shell');
  const { view, receivedAt, error, act, send } = useMatch(services, initial);
  const elapsed = useElapsed(view, receivedAt);
  const snapshotSource = useRef<SnapshotSource>(undefined);
  const sent = useRef(new Set<string>());

  const faces = useMemo(() => {
    const result: Record<string, PlayerFace> = {};
    let index = 0;
    for (const seat of view.seats) {
      const character = characters.find((item) => item.characterId === seat.characterId);
      result[seat.id] = {
        name: seat.name,
        color:
          seat.kind === 'user'
            ? USER_COLOR
            : (SEAT_COLORS[index++ % SEAT_COLORS.length] ?? seat.color),
        avatar: seat.kind === 'user' ? (user?.avatar ?? null) : (character?.avatar ?? null),
      };
    }
    return result;
  }, [characters, user, view.seats]);

  // 接龙：后台要链上某一棒的画时，离屏渲染成 512 × 384 的 PNG 交上去，不显示在屏幕上。
  useEffect(() => {
    for (const request of view.chain?.renderRequests ?? []) {
      if (sent.current.has(request.requestId)) continue;
      sent.current.add(request.requestId);
      void (async () => {
        const image = await toSnapshot(renderSegmentsToDataUrl(request.segments)).catch(
          () => undefined,
        );
        if (image)
          await send({ op: 'snapshot', matchId: view.id, requestId: request.requestId, image });
      })();
    }
  }, [send, view.chain?.renderRequests, view.id]);

  // 后台要截图时，截下此刻画面（与用户看到的一致）交上去。
  useEffect(() => {
    for (const requestId of view.snapshotRequests) {
      if (sent.current.has(requestId)) continue;
      sent.current.add(requestId);
      void (async () => {
        const image = await snapshotSource.current?.capture().catch(() => undefined);
        if (image) await send({ op: 'snapshot', matchId: view.id, requestId, image });
      })();
    }
  }, [send, view.id, view.snapshotRequests]);

  // 音效：拿上一帧和这一帧比较，只对新出现的时刻出声；挂载后的第一帧只记录。
  const audio = useGameAudio();
  const cuePrev = useRef<DrawGuessCueState | undefined>(undefined);
  const round = view.round;
  const cueState: DrawGuessCueState = {
    finished: view.chain
      ? view.chain.phase === 'done'
      : view.status === 'finished' || (view.status !== 'abandoned' && round === null),
    round: round?.index ?? null,
    phase: round?.phase ?? null,
    remaining:
      round?.phase === 'drawing' && round.limit !== null && view.status === 'active'
        ? Math.ceil(round.limit - elapsed)
        : null,
    correct: (round?.feed ?? []).flatMap((entry) =>
      entry.kind === 'correct' ? [{ id: entry.id, self: entry.seat === view.userSeat }] : [],
    ),
  };
  const cueKey = JSON.stringify(cueState);
  useEffect(() => {
    const next = JSON.parse(cueKey) as DrawGuessCueState;
    for (const cue of drawGuessCues(cuePrev.current, next)) audio.play(cue);
    cuePrev.current = next;
  }, [audio, cueKey]);

  const paused = view.status === 'paused';
  useEffect(() => {
    audio.duck('paused', paused);
    return () => audio.duck('paused', false);
  }, [audio, paused]);

  // 离开这局（回主屏或返回开局页）时暂停，下次从剩余时间继续。
  const latest = useRef(view);
  latest.current = view;
  usePauseOnLeave(() => {
    if (latest.current.status === 'active')
      void services
        .gameCenterRequest({
          op: 'game',
          game: 'draw-guess',
          input: { op: 'pause', matchId: latest.current.id },
        })
        .catch(() => undefined);
  });

  const onDrawing = useCallback(
    (round: number, document: CanvasDocument) =>
      void send({ op: 'save-drawing', matchId: view.id, round, document }),
    [send, view.id],
  );

  const chain = view.chain;
  if (chain && view.status !== 'abandoned')
    return (
      <>
        {chain.phase === 'reveal' || chain.phase === 'done' ? (
          <RevealScreen act={act} chain={chain} faces={faces} onDone={onLobby} view={view} />
        ) : (
          <ChainScreen
            act={act}
            chain={chain}
            elapsed={elapsed}
            faces={faces}
            feed={chain.feed}
            onDrawing={onDrawing}
            view={view}
          />
        )}
        {error && (
          <p className="dg-toast" role="alert">
            {t(`gameCenter.drawGuess.errors.${error}`)}
          </p>
        )}
        {view.status === 'paused' && (
          <div
            className="dg-paused dg-paused-overlay"
            role="dialog"
            aria-label={t('gameCenter.drawGuess.paused')}
          >
            <h2>{t('gameCenter.drawGuess.paused')}</h2>
            <p className="dg-muted">{t('gameCenter.drawGuess.pausedHint')}</p>
            <div className="dg-results-actions">
              <button
                className="dg-secondary"
                onClick={() => void act({ op: 'abandon' }).then(onLobby)}
                type="button"
              >
                {t('gameCenter.drawGuess.abandon')}
              </button>
              <button
                className="dg-primary"
                onClick={() => void act({ op: 'resume' })}
                type="button"
              >
                <Play aria-hidden="true" size={16} /> {t('gameCenter.drawGuess.resume')}
              </button>
            </div>
          </div>
        )}
      </>
    );
  if (view.status === 'finished' || (view.status !== 'abandoned' && view.round === null))
    return <Results faces={faces} onAgain={onLobby} onExit={onExit} view={view} />;
  if (view.status === 'abandoned' || !view.round)
    return (
      <section className="dg-paused">
        <p>{t('gameCenter.drawGuess.abandoned')}</p>
        <button className="dg-primary" onClick={onLobby} type="button">
          {t('gameCenter.drawGuess.backToLobby')}
        </button>
      </section>
    );
  return (
    <>
      <RoundScreen
        act={act}
        elapsed={elapsed}
        faces={faces}
        onDrawing={onDrawing}
        round={view.round}
        snapshotSource={snapshotSource}
        view={view}
      />
      {error && (
        <p className="dg-toast" role="alert">
          {t(`gameCenter.drawGuess.errors.${error}`)}
        </p>
      )}
      {view.status === 'paused' && (
        <div
          className="dg-paused dg-paused-overlay"
          role="dialog"
          aria-label={t('gameCenter.drawGuess.paused')}
        >
          <h2>{t('gameCenter.drawGuess.paused')}</h2>
          <p className="dg-muted">{t('gameCenter.drawGuess.pausedHint')}</p>
          <div className="dg-results-actions">
            <button
              className="dg-secondary"
              onClick={() => void act({ op: 'abandon' }).then(onLobby)}
              type="button"
            >
              {t('gameCenter.drawGuess.abandon')}
            </button>
            <button className="dg-primary" onClick={() => void act({ op: 'resume' })} type="button">
              <Play aria-hidden="true" size={16} /> {t('gameCenter.drawGuess.resume')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
