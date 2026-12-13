import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GamePageProps } from '../../game-registry';
import { ActionBar } from './action-bar';
import { DEMO_PAIRS, DEMO_SEATS, USER_ID } from './demo-data';
import {
  advance,
  candidatesFor,
  createGame,
  roleOf,
  submitText,
  submitVote,
  wordOf,
  type Beat,
  type DemoGame,
} from './demo-engine';
import { Lobby, type LobbySetup } from './lobby';
import { FinalResults, GameEnd, type Totals } from './results';
import { Cast } from './cast';
import { Hud } from './hud';
import { StagePanel } from './stage-panel';
import { WordCard } from './word-card';
import './undercover.css';

/**
 * 谁是卧底（占位版）：开局页 → 多局对局 → 总成绩。对局由本地演示脚本推进，
 * 接入后台后换成对局视图，组件结构保持不变。
 */
const SETUP_KEY = 'limea.gameCenter.undercover.setup';

function readSetup(): LobbySetup {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(SETUP_KEY) ?? 'null',
    ) as Partial<LobbySetup> | null;
    const games = [1, 2, 3, 4].includes(parsed?.games as number)
      ? (parsed!.games as LobbySetup['games'])
      : 1;
    return { games, readAloud: parsed?.readAloud !== false };
  } catch {
    return { games: 1, readAloud: true };
  }
}

/** 每一步停留多久（毫秒）。开朗读时按字数估算念完的时间。 */
function beatDuration(beat: Beat, readAloud: boolean): number | undefined {
  switch (beat.type) {
    case 'deal':
      return 1800;
    case 'banner':
      return 1400;
    case 'thinking':
      return 900;
    case 'line':
      return readAloud ? Math.min(5000, Math.max(1800, [...beat.text].length * 220)) : 2500;
    case 'tally':
      return 3200;
    case 'out':
      return 2800;
    case 'none':
      return 2000;
    case 'await':
    case 'over':
      return undefined;
  }
}

type Phase = 'lobby' | 'playing' | 'final';

export default function Undercover(_props: GamePageProps) {
  const { t } = useTranslation('shell');
  const [setup, setSetup] = useState(readSetup);
  const [phase, setPhase] = useState<Phase>('lobby');
  const [gameIndex, setGameIndex] = useState(0);
  const [game, setGame] = useState<DemoGame>();
  const [totals, setTotals] = useState<Totals>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const scored = useRef<DemoGame>(undefined);
  const seats = DEMO_SEATS;

  const updateSetup = (next: LobbySetup) => {
    setSetup(next);
    try {
      localStorage.setItem(SETUP_KEY, JSON.stringify(next));
    } catch {
      // 存储不可用时只在本次生效。
    }
  };

  const startGame = (index: number) => {
    setGameIndex(index);
    setSelected(null);
    setGame(createGame(DEMO_PAIRS[index % DEMO_PAIRS.length]!, seats));
  };

  // 自动推进：除了等你操作和整局结束，其余每一步按时长往下走。
  useEffect(() => {
    if (!game) return;
    const duration = beatDuration(game.beat, setup.readAloud);
    if (duration === undefined) return;
    const timer = window.setTimeout(
      () => setGame((current) => current && advance(current)),
      duration / speed,
    );
    return () => window.clearTimeout(timer);
  }, [game, setup.readAloud, speed]);

  // 一局结束时把得分累加进总成绩，每局只算一次。
  useEffect(() => {
    if (!game || game.beat.type !== 'over' || scored.current === game) return;
    scored.current = game;
    const winner = game.beat.winner;
    setTotals((current) => {
      const next = { ...current };
      for (const seat of game.seats) {
        const score = game.scores?.[seat.id];
        const prev = next[seat.id] ?? { total: 0, wins: 0, hits: 0 };
        next[seat.id] = {
          total: prev.total + (score?.total ?? 0),
          wins: prev.wins + (roleOf(game, seat.id) === winner ? 1 : 0),
          hits: prev.hits + (score?.hits ?? 0),
        };
      }
      return next;
    });
  }, [game]);

  const onNext = () => {
    if (gameIndex + 1 >= setup.games) setPhase('final');
    else startGame(gameIndex + 1);
  };

  const view = useMemo(() => {
    if (!game) return undefined;
    const beat = game.beat;
    const out: Record<string, { role: (typeof game.out)[string]['role'] }> = { ...game.out };
    if (beat.type === 'out') out[beat.seat] = { role: beat.role };
    const voting = beat.type === 'await' && (beat.stage === 'vote' || beat.stage === 'revote');
    return {
      out,
      voting,
      selectable: voting ? candidatesFor(game, USER_ID) : [],
      speaking: beat.type === 'line' ? beat.seat : undefined,
      thinking: beat.type === 'thinking' ? beat.seat : undefined,
      bubble: beat.type === 'line' ? { seat: beat.seat, text: beat.text } : undefined,
      tally: beat.type === 'tally' ? { votes: beat.votes, counts: beat.counts } : undefined,
      tied: game.stage === 'tie' || game.stage === 'revote' ? game.tied : [],
    };
  }, [game]);

  if (phase === 'lobby' || !game || !view) {
    return (
      <div className="undercover">
        <Lobby
          onSetup={updateSetup}
          onStart={() => {
            setTotals({});
            scored.current = undefined;
            setPhase('playing');
            startGame(0);
          }}
          seats={seats}
          setup={setup}
        />
      </div>
    );
  }

  if (phase === 'final') {
    return (
      <div className="undercover">
        <FinalResults
          games={setup.games}
          onAgain={() => setPhase('lobby')}
          seats={seats}
          totals={totals}
        />
      </div>
    );
  }

  const beat = game.beat;
  const banner =
    beat.type === 'deal' ? (
      <span className="uc-banner" key="deal">
        <strong>{t('gameCenter.undercover.status.deal')}</strong>
      </span>
    ) : beat.type === 'banner' ? (
      <span className="uc-banner" key={`${game.round}-${beat.stage}`}>
        <span>{t('gameCenter.undercover.roundLabel', { round: game.round + 1 })}</span>
        <strong>{t(`gameCenter.undercover.stages.${beat.stage}`)}</strong>
      </span>
    ) : beat.type === 'none' ? (
      <span className="uc-banner" key={`none-${game.round}`}>
        <strong>{t('gameCenter.undercover.log.none')}</strong>
      </span>
    ) : beat.type === 'out' ? (
      <span className="uc-banner" data-role={beat.role} key={`out-${beat.seat}`}>
        <span>{seats.find((seat) => seat.id === beat.seat)?.name}</span>
        <strong>{t('gameCenter.undercover.outBanner')}</strong>
      </span>
    ) : undefined;

  return (
    <div className="undercover">
      <div className="uc-play">
        <Hud
          game={game}
          gameIndex={gameIndex}
          games={setup.games}
          readAloud={setup.readAloud}
          seats={seats}
        />
        <div className="uc-stage">
          <StagePanel game={game} seats={seats} />
          <div className="uc-banner-slot" aria-live="polite">
            {banner}
          </div>
          <Cast
            alive={game.alive}
            bubble={view.bubble}
            dealing={beat.type === 'deal'}
            onSelect={(seat) => setSelected((current) => (current === seat ? null : seat))}
            out={view.out}
            revealed={
              beat.type === 'over'
                ? Object.fromEntries(
                    seats.map((seat) => [
                      seat.id,
                      { role: roleOf(game, seat.id), word: wordOf(game, seat.id) },
                    ]),
                  )
                : undefined
            }
            seats={seats}
            selectable={view.selectable}
            selected={view.voting ? selected : undefined}
            speaking={view.speaking}
            tally={view.tally}
            thinking={view.thinking}
            tied={view.tied}
          />
        </div>
        <div className="uc-bottom">
          <WordCard word={wordOf(game, USER_ID)} />
          <ActionBar
            game={game}
            onSkipLine={() => setGame((current) => current && advance(current))}
            onSpeed={setSpeed}
            onText={(text) => {
              const result = submitText(game, text);
              if (!result.ok) return result.reason;
              setGame(result.game);
              return undefined;
            }}
            onVote={(target) => {
              setSelected(null);
              setGame(submitVote(game, target));
            }}
            seats={seats}
            selected={selected}
            speed={speed}
          />
        </div>
      </div>
      {beat.type === 'over' && (
        <GameEnd
          count={setup.games}
          game={game}
          index={gameIndex}
          key={gameIndex}
          onNext={onNext}
        />
      )}
    </div>
  );
}
