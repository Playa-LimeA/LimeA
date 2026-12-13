import { Check, Plus } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  GameCenterErrorCode,
  GameCharacterOption,
  GameModelInfo,
  GameUserIdentity,
} from '../../../../../../shared/contracts/game-center';
import type { BanterLevel, MatchSummary } from '../../../../../../shared/games/draw-guess/view';
import icon from '../../../../assets/game-center/draw-guess/icon.jpg';
import { Avatar } from './players';

const SEATS = 6;
const MAX_CHARACTERS = 5;
const LEVELS: BanterLevel[] = [0, 1, 2, 3];
const LEVEL_KEYS = ['off', 'mild', 'buddy', 'savage'] as const;
export const SEAT_COLORS = ['#ffb547', '#4fd1c5', '#9f8cff', '#7cc96b', '#ff8a5c'];
export const USER_COLOR = '#ff5d8f';

/** 设计文档 6.4 的用量估算：作画 1.5、补笔 2、看图 4 × 猜题角色、聊天和揭晓。 */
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
  drawsEach: 1 | 2;
  banter: BanterLevel;
}

export function Lobby({
  characters,
  user,
  model,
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
  const modelProblem: GameCenterErrorCode | undefined =
    model === null
      ? 'game-model-unavailable'
      : model && !model.imageInput
        ? 'game-model-no-vision'
        : undefined;
  const problem = modelProblem ?? error;
  const userName = user?.nickname.trim() || t('gameCenter.drawGuess.you');
  const resumable = matches.filter(
    (match) => match.status === 'paused' || match.status === 'active',
  );
  const canStart = seated.length > 0 && !modelProblem && model !== undefined && !starting;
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
            <span className="dg-setup-label" id="dg-draws-label">
              {t('gameCenter.drawGuess.rounds')}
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
                  {t('gameCenter.drawGuess.drawsEach', { count: value })}
                </button>
              ))}
            </div>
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
              {model === undefined ? t('gameCenter.drawGuess.loading') : (model?.label ?? '—')}
            </span>
          </div>
          <div className="dg-setup-row">
            <span className="dg-setup-label">{t('gameCenter.drawGuess.usage')}</span>
            <span className="dg-setup-value">
              {t('gameCenter.drawGuess.usageValue', {
                count: estimateCalls(Math.max(1, seated.length), setup.drawsEach, setup.banter),
              })}
            </span>
          </div>
          <p className="dg-rules">{t('gameCenter.drawGuess.rulesSummary')}</p>
          {problem && (
            <p className="dg-error" role="alert">
              {t(`gameCenter.drawGuess.errors.${problem}`)}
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
