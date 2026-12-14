import { Check, Volume2, VolumeX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  GameCenterErrorCode,
  GameCharacterModels,
  GameCharacterOption,
  GameModelInfo,
  GameUserIdentity,
} from '../../../../../../shared/contracts/game-center';
import { estimateCalls, undercoverCount } from '../../../../../../shared/games/undercover/scoring';
import type {
  UndercoverMatchSummary,
  UndercoverWordBankSummary,
} from '../../../../../../shared/games/undercover/view';
import { Select, type SelectOption } from '../../../../components/ui/select';
import { Cast, SeatAvatar } from './cast';
import { SEAT_COLORS, USER_COLOR, type SeatActor } from './match-client';

const BUILTIN_BANK_VALUE = '__builtin__';

export const MIN_CHARACTERS = 3;
export const MAX_CHARACTERS = 7;

export interface LobbySetup {
  selected: string[];
  games: 1 | 2 | 3 | 4;
  readAloud: boolean;
  wordBankId: string | null;
}

/** 语音功能是否开启，以及每位角色绑定的音色名（未绑定为 null）。 */
export interface SpeechVoices {
  enabled: boolean;
  voices: Record<string, string | null>;
}

const GAME_COUNTS = [1, 2, 3, 4] as const;

/** 开局页：从角色库请 3 到 7 位角色入座，右侧设置局数、朗读开关并查看预计调用。 */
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
  speech,
}: {
  characters: GameCharacterOption[] | undefined;
  user: GameUserIdentity | undefined;
  model: GameModelInfo | null | undefined;
  characterModels: GameCharacterModels | undefined;
  wordBanks: UndercoverWordBankSummary[];
  matches: UndercoverMatchSummary[];
  setup: LobbySetup;
  onSetup: (setup: LobbySetup) => void;
  onStart: () => void;
  onResume: (matchId: string) => void;
  starting: boolean;
  error: GameCenterErrorCode | undefined;
  speech: SpeechVoices | undefined;
}) {
  const { t } = useTranslation('shell');
  const seated = setup.selected
    .map((id) => characters?.find((item) => item.characterId === id))
    .filter((item): item is GameCharacterOption => Boolean(item));

  const wordBankOptions: SelectOption[] = [
    {
      value: BUILTIN_BANK_VALUE,
      label: t('gameCenter.undercover.builtinWordBank'),
    },
    ...wordBanks.map((bank) => ({
      value: bank.bankId,
      label: `${bank.name} (${bank.pairCount})`,
      description: bank.prompt,
    })),
  ];
  const selectedWordBank =
    setup.wordBankId && wordBanks.some((bank) => bank.bankId === setup.wordBankId)
      ? setup.wordBankId
      : BUILTIN_BANK_VALUE;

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
  // 谁是卧底只要求模型可用，不要求支持看图。
  const modelProblem: GameCenterErrorCode | undefined = seatModels.some(
    (item) => item.info === null,
  )
    ? 'game-model-unavailable'
    : undefined;
  const problem = modelProblem ?? error;
  const userName = user?.nickname.trim() || t('gameCenter.undercover.you');

  const previewSeats: SeatActor[] = [
    {
      id: 'user',
      name: userName,
      color: USER_COLOR,
      avatar: user?.avatar ?? null,
      portrait: user?.portrait ?? null,
      isUser: true,
      model: '',
      voice: null,
    },
    ...seated.map((character, index) => ({
      id: character.characterId,
      name: character.name,
      color: SEAT_COLORS[index % SEAT_COLORS.length]!,
      avatar: character.avatar,
      portrait: character.portrait,
      model: modelFor(character.characterId)?.label ?? '',
      voice: speech?.voices[character.characterId] ?? null,
    })),
  ];
  const speechReady = speech?.enabled === true;
  const readAloud = setup.readAloud && speechReady;
  const missingVoice = seated.filter((character) => !speech?.voices[character.characterId]);

  const resumable = matches.filter(
    (match) => match.status === 'paused' || match.status === 'active',
  );
  const enoughCharacters = seated.length >= MIN_CHARACTERS && seated.length <= MAX_CHARACTERS;
  const canStart =
    enoughCharacters &&
    !modelProblem &&
    seatModels.every((item) => item.info !== undefined) &&
    !starting;

  return (
    <section className="uc-lobby">
      <header className="uc-lobby-head">
        <div>
          <h1>{t('gameCenter.games.undercover.name')}</h1>
          <p>{t('gameCenter.undercover.tagline')}</p>
        </div>
      </header>
      <div className="uc-lobby-body">
        <div className="uc-lobby-stage">
          <p className="uc-lobby-caption">
            {t('gameCenter.undercover.tableCaption', {
              count: previewSeats.length,
              spies: undercoverCount(Math.max(4, previewSeats.length)),
            })}
          </p>
          <Cast
            onSelect={(id) => toggle(id)}
            seats={previewSeats}
            selectable={seated.map((item) => item.characterId)}
            showSetup
            showVoice={readAloud}
          />
          <div className="uc-roster">
            <p className="uc-setup-label">
              {t('gameCenter.undercover.pickCharacters', {
                min: MIN_CHARACTERS,
                max: MAX_CHARACTERS,
              })}
            </p>
            {characters === undefined ? (
              <p className="uc-setup-note">{t('gameCenter.undercover.loading')}</p>
            ) : characters.length === 0 ? (
              <p className="uc-setup-note">{t('gameCenter.undercover.noCharacters')}</p>
            ) : (
              <ul className="uc-roster-list">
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
                        <SeatAvatar
                          seat={{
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
        <aside className="uc-setup">
          {resumable.length > 0 && (
            <div className="uc-setup-row uc-setup-column">
              <span className="uc-setup-label">{t('gameCenter.undercover.unfinished')}</span>
              {resumable.slice(0, 3).map((match) => (
                <button
                  className="uc-resume"
                  key={match.id}
                  onClick={() => onResume(match.id)}
                  type="button"
                >
                  <span>{match.seatNames.slice(1).join('、')}</span>
                  <span className="uc-setup-value">
                    {t('gameCenter.undercover.gameOf', {
                      index: Math.min(match.roundIndex + 1, match.roundCount),
                      count: match.roundCount,
                    })}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="uc-setup-row uc-setup-column">
            <span className="uc-setup-label" id="uc-games-label">
              {t('gameCenter.undercover.games')}
            </span>
            <div aria-labelledby="uc-games-label" className="uc-segmented" role="radiogroup">
              {GAME_COUNTS.map((value) => (
                <button
                  aria-checked={setup.games === value}
                  key={value}
                  onClick={() => onSetup({ ...setup, games: value })}
                  role="radio"
                  type="button"
                >
                  {t('gameCenter.undercover.gamesValue', { count: value })}
                </button>
              ))}
            </div>
          </div>
          <div className="uc-setup-row uc-setup-column">
            <span className="uc-setup-label" id="uc-word-bank-label">
              {t('gameCenter.undercover.wordBank')}
            </span>
            <Select
              aria-labelledby="uc-word-bank-label"
              onValueChange={(value) =>
                onSetup({ ...setup, wordBankId: value === BUILTIN_BANK_VALUE ? null : value })
              }
              options={wordBankOptions}
              value={selectedWordBank}
            />
          </div>
          <div className="uc-setup-row">
            <span className="uc-setup-label" id="uc-read-label">
              {t('gameCenter.undercover.readAloud')}
            </span>
            <button
              aria-checked={readAloud}
              aria-labelledby="uc-read-label"
              className="uc-switch"
              disabled={!speechReady}
              onClick={() => onSetup({ ...setup, readAloud: !setup.readAloud })}
              role="switch"
              type="button"
            >
              {readAloud ? (
                <Volume2 aria-hidden="true" size={14} />
              ) : (
                <VolumeX aria-hidden="true" size={14} />
              )}
              <span>
                {readAloud ? t('gameCenter.undercover.on') : t('gameCenter.undercover.off')}
              </span>
            </button>
          </div>
          {speech && !speechReady && (
            <p className="uc-setup-note">{t('gameCenter.undercover.speechOff')}</p>
          )}
          {readAloud && missingVoice.length > 0 && (
            <p className="uc-setup-note">
              {t('gameCenter.undercover.voiceMissing', {
                names: missingVoice.map((character) => character.name).join('、'),
              })}
            </p>
          )}
          <div className="uc-setup-row">
            <span className="uc-setup-label">{t('gameCenter.undercover.usage')}</span>
            <span className="uc-setup-value">
              {t('gameCenter.undercover.usageValue', {
                count: estimateCalls(Math.max(MIN_CHARACTERS, seated.length), setup.games),
              })}
            </span>
          </div>
          <p className="uc-rules">{t('gameCenter.undercover.rulesSummary')}</p>
          {!enoughCharacters && characters !== undefined && (
            <p className="uc-setup-note">
              {t('gameCenter.undercover.needMoreCharacters', { min: MIN_CHARACTERS })}
            </p>
          )}
          {problem && (
            <p className="uc-setup-error" role="alert">
              {t(`gameCenter.drawGuess.errors.${problem}`)}
            </p>
          )}
          <button className="uc-primary" disabled={!canStart} onClick={onStart} type="button">
            {starting ? t('gameCenter.undercover.starting') : t('gameCenter.undercover.start')}
          </button>
        </aside>
      </div>
    </section>
  );
}
