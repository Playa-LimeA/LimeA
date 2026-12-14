import { Check, Plus } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  GameCenterErrorCode,
  GameCharacterModels,
  GameCharacterOption,
  GameModelInfo,
  GameUserIdentity,
} from '../../../../../../shared/contracts/game-center';
import {
  ROUND_SECONDS_OPTIONS,
  type RoundSecondsOption,
} from '../../../../../../shared/games/draw-guess/scoring';
import type {
  BanterLevel,
  DrawGuessWordBankSummary,
  MatchSummary,
} from '../../../../../../shared/games/draw-guess/view';
import { Select, type SelectOption } from '../../../../components/ui/select';
import icon from '../../../../assets/game-center/draw-guess/icon.jpg';
import { Avatar } from './players';

const BUILTIN_BANK_VALUE = '__builtin__';

const SEATS = 6;
const MAX_CHARACTERS = 5;
const LEVELS: BanterLevel[] = [0, 1, 2, 3];
const LEVEL_KEYS = ['off', 'mild', 'buddy', 'savage'] as const;
export const SEAT_COLORS = ['#ffb547', '#4fd1c5', '#9f8cff', '#7cc96b', '#ff8a5c'];
export const USER_COLOR = '#ff5d8f';

/** 设计文档 6.4 的用量估算：作画 1.5、补笔 2、看图 4 × 猜题角色、聊天和揭晓。 */
/** 接龙：角色画的棒、角色猜的棒各一次，投票按每位角色 × 不是自己画的幅数。 */
export function estimateChainCalls(characters: number, laps: 1 | 2, banter: BanterLevel): number {
  const steps = (characters + 1) * laps;
  const drawings = Math.ceil(steps / 2);
  const byCharacters = Math.round((steps * characters) / (characters + 1));
  const votes = characters * Math.max(0, drawings - 1);
  const chat = banter > 0 ? Math.round(steps / 2) : 0;
  return Math.max(1, byCharacters + votes + chat);
}

export function estimateCalls(characters: number, drawsEach: 1 | 2, banter: BanterLevel): number {
  const rounds = (characters + 1) * drawsEach;
  const draw = characters * drawsEach * 1.5;
  const extra = characters * drawsEach * 2;
  const looks = rounds * 4 * characters - characters * drawsEach * 4;
  const talk = banter > 0 ? rounds * 2 : 0;
  return Math.round(draw + extra + looks + talk);
}

export interface LobbySetup {
  selected: string[];
  /** 经典模式是每人画几次，接龙模式是接龙圈数。 */
  drawsEach: 1 | 2;
  mode: 'classic' | 'chain';
  banter: BanterLevel;
  roundSeconds: RoundSecondsOption;
  wordBankId: string | null;
}

export function Lobby({
  characters,
  user,
  model,
  characterModels,
  wordBanks,
  matches,
  setup,
  onSetup,
  onStart,
  onResume,
  starting,
  error,
}: {
  characters: GameCharacterOption[] | undefined;
  user: GameUserIdentity | undefined;
  model: GameModelInfo | null | undefined;
  characterModels: GameCharacterModels | undefined;
  wordBanks: DrawGuessWordBankSummary[];
  matches: MatchSummary[];
  setup: LobbySetup;
  onSetup: (setup: LobbySetup) => void;
  onStart: () => void;
  onResume: (matchId: string) => void;
  starting: boolean;
  error: GameCenterErrorCode | undefined;
}) {
  const { t } = useTranslation('shell');
  const seated = setup.selected
    .map((id) => characters?.find((item) => item.characterId === id))
    .filter((item): item is GameCharacterOption => Boolean(item));
  const toggle = (characterId: string) => {
    const has = setup.selected.includes(characterId);
    if (!has && setup.selected.length >= MAX_CHARACTERS) return;
    onSetup({
      ...setup,
      selected: has
        ? setup.selected.filter((id) => id !== characterId)
        : [...setup.selected, characterId],
    });
  };
  /** 这位角色这局会用的模型：游戏中心里单独指定的，否则是当前聊天模型。 */
  const modelFor = (characterId: string): GameModelInfo | null | undefined => {
    const selection = characterModels?.assignments[characterId];
    if (!selection) return model;
    const option = characterModels?.profiles
      .find((item) => item.profileId === selection.profileId)
      ?.models.find((item) => item.offeringId === selection.offeringId);
    return option ? { label: option.label, imageInput: option.imageInput } : model;
  };
  const seatModels = seated.map((character) => ({
    character,
    info: modelFor(character.characterId),
  }));
  const blind = seatModels.find((item) => item.info && !item.info.imageInput);
  const modelProblem: GameCenterErrorCode | undefined = seatModels.some(
    (item) => item.info === null,
  )
    ? 'game-model-unavailable'
    : blind
      ? 'game-model-no-vision'
      : undefined;
  const labels = [...new Set(seatModels.flatMap((item) => (item.info ? [item.info.label] : [])))];
  const problem = modelProblem ?? error;
  const userName = user?.nickname.trim() || t('gameCenter.drawGuess.you');
  const resumable = matches.filter(
    (match) => match.status === 'paused' || match.status === 'active',
  );
  const wordBankOptions: SelectOption[] = [
    {
      value: BUILTIN_BANK_VALUE,
      label: t('gameCenter.drawGuess.builtinWordBank'),
    },
    ...wordBanks.map((bank) => ({
      value: bank.bankId,
      label: `${bank.name} (${bank.wordCount})`,
      description: bank.prompt,
    })),
  ];
  const selectedWordBank =
    setup.wordBankId && wordBanks.some((bank) => bank.bankId === setup.wordBankId)
      ? setup.wordBankId
      : BUILTIN_BANK_VALUE;
  const canStart =
    seated.length > 0 &&
    !modelProblem &&
    seatModels.every((item) => item.info !== undefined) &&
    !starting;
  return (
    <section className="dg-lobby">
      <header className="dg-lobby-head">
        <img alt="" className="dg-lobby-icon" draggable={false} src={icon} />
        <div>
          <h1>{t('gameCenter.games.draw-guess.name')}</h1>
          <p>{t('gameCenter.drawGuess.lobbyTagline')}</p>
        </div>
      </header>
      <div className="dg-lobby-body">
        <div className="dg-lobby-left">
          <div className="dg-table" aria-label={t('gameCenter.drawGuess.seatsLabel')} role="list">
            <div className="dg-table-top" aria-hidden="true">
              <span>{t('gameCenter.drawGuess.tableCaption', { count: seated.length + 1 })}</span>
            </div>
            {Array.from({ length: SEATS }, (_, index) => {
              const style = { '--seat': index } as CSSProperties;
              if (index === 0)
                return (
                  <div className="dg-seat" key="user" role="listitem" style={style}>
                    <Avatar
                      player={{ name: userName, color: USER_COLOR, avatar: user?.avatar ?? null }}
                      size="lg"
                    />
                    <span className="dg-seat-name">{userName}</span>
                    <span className="dg-seat-tag">{t('gameCenter.drawGuess.host')}</span>
                  </div>
                );
              const character = seated[index - 1];
              if (!character)
                return (
                  <div className="dg-seat dg-seat-empty" key={index} role="listitem" style={style}>
                    <span className="dg-seat-plus">
                      <Plus aria-hidden="true" size={20} />
                    </span>
                    <span className="dg-seat-name">{t('gameCenter.drawGuess.emptySeat')}</span>
                  </div>
                );
              return (
                <button
                  className="dg-seat"
                  key={character.characterId}
                  onClick={() => toggle(character.characterId)}
                  role="listitem"
                  style={style}
                  title={t('gameCenter.drawGuess.removeSeat', { name: character.name })}
                  type="button"
                >
                  <Avatar
                    player={{
                      name: character.name,
                      color: SEAT_COLORS[(index - 1) % SEAT_COLORS.length]!,
                      avatar: character.avatar,
                    }}
                    size="lg"
                  />
                  <span className="dg-seat-name">{character.name}</span>
                  <span
                    className="dg-seat-tag"
                    data-warning={
                      modelFor(character.characterId)?.imageInput === false || undefined
                    }
                  >
                    {modelFor(character.characterId)?.label ?? ''}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="dg-roster">
            <p className="dg-setup-label">
              {t('gameCenter.drawGuess.pickCharacters', { max: MAX_CHARACTERS })}
            </p>
            {characters === undefined ? (
              <p className="dg-muted">{t('gameCenter.drawGuess.loading')}</p>
            ) : characters.length === 0 ? (
              <p className="dg-muted">{t('gameCenter.drawGuess.noCharacters')}</p>
            ) : (
              <ul className="dg-roster-list">
                {characters.map((character, index) => {
                  const picked = setup.selected.includes(character.characterId);
                  return (
                    <li key={character.characterId}>
                      <button
                        aria-pressed={picked}
                        disabled={!picked && setup.selected.length >= MAX_CHARACTERS}
                        onClick={() => toggle(character.characterId)}
                        title={character.description}
                        type="button"
                      >
                        <Avatar
                          player={{
                            name: character.name,
                            color: SEAT_COLORS[index % SEAT_COLORS.length]!,
                            avatar: character.avatar,
                          }}
                          size="sm"
                        />
                        <span>{character.name}</span>
                        {picked && <Check aria-hidden="true" size={14} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
        <aside className="dg-setup dg-taped" data-tape="center">
          {resumable.length > 0 && (
            <div className="dg-setup-row dg-setup-column">
              <span className="dg-setup-label">{t('gameCenter.drawGuess.unfinished')}</span>
              {resumable.slice(0, 3).map((match) => (
                <button
                  className="dg-resume"
                  key={match.id}
                  onClick={() => onResume(match.id)}
                  type="button"
                >
                  <span>{match.seatNames.slice(1).join('、')}</span>
                  <span className="dg-muted">
                    {t('gameCenter.drawGuess.roundOf', {
                      index: match.roundIndex + 1,
                      count: match.roundCount,
                    })}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="dg-setup-row dg-setup-column">
            <span className="dg-setup-label" id="dg-mode-label">
              {t('gameCenter.drawGuess.mode')}
            </span>
            <div
              aria-labelledby="dg-mode-label"
              className="dg-segmented dg-segmented-2"
              role="radiogroup"
            >
              {(['classic', 'chain'] as const).map((value) => (
                <button
                  aria-checked={setup.mode === value}
                  key={value}
                  onClick={() =>
                    onSetup({
                      ...setup,
                      mode: value,
                      // 接龙默认 2 圈：只有 1 圈时一部分人只画、一部分人只猜。
                      drawsEach: value === 'chain' ? 2 : setup.drawsEach,
                    })
                  }
                  role="radio"
                  type="button"
                >
                  {t(`gameCenter.drawGuess.modes.${value}`)}
                </button>
              ))}
            </div>
            <p className="dg-setup-note">{t(`gameCenter.drawGuess.modeHints.${setup.mode}`)}</p>
          </div>
          <div className="dg-setup-row dg-setup-column">
            <span className="dg-setup-label" id="dg-draws-label">
              {t(
                setup.mode === 'chain'
                  ? 'gameCenter.drawGuess.laps'
                  : 'gameCenter.drawGuess.rounds',
              )}
            </span>
            <div
              aria-labelledby="dg-draws-label"
              className="dg-segmented dg-segmented-2"
              role="radiogroup"
            >
              {([1, 2] as const).map((value) => (
                <button
                  aria-checked={setup.drawsEach === value}
                  key={value}
                  onClick={() => onSetup({ ...setup, drawsEach: value })}
                  role="radio"
                  type="button"
                >
                  {t(
                    setup.mode === 'chain'
                      ? 'gameCenter.drawGuess.lapsCount'
                      : 'gameCenter.drawGuess.drawsEach',
                    { count: value },
                  )}
                </button>
              ))}
            </div>
            {setup.mode === 'chain' && setup.drawsEach === 1 && (
              <p className="dg-setup-note">{t('gameCenter.drawGuess.oneLapNote')}</p>
            )}
          </div>
          <div className="dg-setup-row dg-setup-column">
            <span className="dg-setup-label" id="dg-duration-label">
              {t('gameCenter.drawGuess.duration')}
            </span>
            <div aria-labelledby="dg-duration-label" className="dg-segmented" role="radiogroup">
              {ROUND_SECONDS_OPTIONS.map((seconds) => (
                <button
                  aria-checked={setup.roundSeconds === seconds}
                  key={seconds}
                  onClick={() => onSetup({ ...setup, roundSeconds: seconds })}
                  role="radio"
                  type="button"
                >
                  {t('gameCenter.drawGuess.secondsShort', { seconds })}
                </button>
              ))}
            </div>
          </div>
          <div className="dg-setup-row dg-setup-column">
            <span className="dg-setup-label" id="dg-word-bank-label">
              {t('gameCenter.drawGuess.wordBank')}
            </span>
            <Select
              aria-labelledby="dg-word-bank-label"
              onValueChange={(value) =>
                onSetup({ ...setup, wordBankId: value === BUILTIN_BANK_VALUE ? null : value })
              }
              options={wordBankOptions}
              value={selectedWordBank}
            />
          </div>
          <div className="dg-setup-row dg-setup-column">
            <span className="dg-setup-label" id="dg-banter-label">
              {t('gameCenter.drawGuess.banter')}
            </span>
            <div aria-labelledby="dg-banter-label" className="dg-segmented" role="radiogroup">
              {LEVELS.map((level) => (
                <button
                  aria-checked={setup.banter === level}
                  key={level}
                  onClick={() => onSetup({ ...setup, banter: level })}
                  role="radio"
                  type="button"
                >
                  {t(`gameCenter.drawGuess.banterLevels.${LEVEL_KEYS[level]}`)}
                </button>
              ))}
            </div>
            <p className="dg-banter-sample">
              {t(`gameCenter.drawGuess.banterSamples.${LEVEL_KEYS[setup.banter]}`)}
            </p>
          </div>
          <div className="dg-setup-row">
            <span className="dg-setup-label">{t('gameCenter.drawGuess.model')}</span>
            <span className="dg-setup-value">
              {seatModels.some((item) => item.info === undefined)
                ? t('gameCenter.drawGuess.loading')
                : labels.length > 1
                  ? t('gameCenter.drawGuess.modelPerSeat', { count: labels.length })
                  : (labels[0] ?? model?.label ?? '—')}
            </span>
          </div>
          <div className="dg-setup-row">
            <span className="dg-setup-label">{t('gameCenter.drawGuess.usage')}</span>
            <span className="dg-setup-value">
              {t('gameCenter.drawGuess.usageValue', {
                count: (setup.mode === 'chain' ? estimateChainCalls : estimateCalls)(
                  Math.max(1, seated.length),
                  setup.drawsEach,
                  setup.banter,
                ),
              })}
            </span>
          </div>
          <p className="dg-rules">
            {t('gameCenter.drawGuess.rulesSummary', {
              seconds: setup.roundSeconds,
              tier: Math.round(setup.roundSeconds / 6),
            })}
          </p>
          {problem && (
            <p className="dg-error" role="alert">
              {problem === 'game-model-no-vision' && blind
                ? t('gameCenter.drawGuess.seatNoVision', { name: blind.character.name })
                : t(`gameCenter.drawGuess.errors.${problem}`)}
            </p>
          )}
          <button className="dg-primary" disabled={!canStart} onClick={onStart} type="button">
            {starting ? t('gameCenter.drawGuess.starting') : t('gameCenter.drawGuess.start')}
          </button>
        </aside>
      </div>
    </section>
  );
}
