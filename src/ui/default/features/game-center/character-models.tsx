import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  GameCharacterModels,
  GameCharacterOption,
} from '../../../../shared/contracts/game-center';

const DEFAULT_VALUE = '';
const SEPARATOR = '\u0000';

function valueOf(selection: { profileId: string; offeringId: string } | undefined): string {
  return selection ? `${selection.profileId}${SEPARATOR}${selection.offeringId}` : DEFAULT_VALUE;
}

/**
 * 游戏中心的角色模型：给单个角色指定某个档案里的某个模型，只影响游戏中心。
 * 下一局开始时生效，进行中的对局不受影响。
 */
export function CharacterModelsSection({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  const [characters, setCharacters] = useState<GameCharacterOption[]>();
  const [models, setModels] = useState<GameCharacterModels>();
  const [saving, setSaving] = useState<string>();
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const [list, current] = await Promise.all([
        services.gameCenterRequest({ op: 'list-characters' }),
        services.gameCenterRequest({ op: 'character-models' }),
      ]);
      if (list.op === 'list-characters') setCharacters(list.characters);
      if (current.op === 'character-models') setModels(current);
      setError(false);
    } catch {
      setError(true);
    }
  }, [services]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (characterId: string, value: string) => {
    const [profileId, offeringId] = value.split(SEPARATOR);
    setSaving(characterId);
    try {
      await services.gameCenterRequest({
        op: 'set-character-model',
        characterId,
        selection: value && profileId && offeringId ? { profileId, offeringId } : null,
      });
      await load();
    } catch {
      setError(true);
    } finally {
      setSaving(undefined);
    }
  };

  const fallback = models?.fallback;
  const defaultLabel = fallback
    ? t('gameCenter.settings.modelDefault', { name: fallback.label })
    : t('gameCenter.settings.modelDefaultNone');

  return (
    <>
      <p className="gc-settings-lead">{t('gameCenter.settings.characterModelsLead')}</p>
      {error && (
        <p className="gc-settings-error" role="alert">
          {t('gameCenter.settings.characterModelsError')}
        </p>
      )}
      <h3 className="gc-settings-section">{t('gameCenter.settings.characterModelsList')}</h3>
      <div className="gc-settings-card gc-model-list">
        {characters === undefined || models === undefined ? (
          <p className="gc-model-empty">{t('gameCenter.settings.loading')}</p>
        ) : characters.length === 0 ? (
          <p className="gc-model-empty">{t('gameCenter.settings.noCharacters')}</p>
        ) : (
          characters.map((character) => {
            const selection = models.assignments[character.characterId];
            const profile = models.profiles.find((item) => item.profileId === selection?.profileId);
            const model = profile?.models.find((item) => item.offeringId === selection?.offeringId);
            const vision = selection ? model?.imageInput : fallback?.imageInput;
            const id = `gc-model-${character.characterId}`;
            return (
              <div className="gc-model-row" key={character.characterId}>
                <span className="gc-model-avatar" aria-hidden="true">
                  {character.avatar ? (
                    <img alt="" draggable={false} src={character.avatar} />
                  ) : (
                    [...character.name][0]
                  )}
                </span>
                <label className="gc-model-name" htmlFor={id}>
                  {character.name}
                  <span className="gc-model-source">
                    {profile
                      ? t('gameCenter.settings.modelFromProfile', { name: profile.name })
                      : t('gameCenter.settings.modelFollowsChat')}
                  </span>
                  {vision === false && (
                    <span className="gc-model-warning">{t('gameCenter.settings.noVision')}</span>
                  )}
                </label>
                <select
                  className="gc-model-select"
                  disabled={saving === character.characterId}
                  id={id}
                  onChange={(event) => void change(character.characterId, event.target.value)}
                  value={valueOf(selection)}
                >
                  <option value={DEFAULT_VALUE}>{defaultLabel}</option>
                  {models.profiles.map((item) => (
                    <optgroup key={item.profileId} label={item.name}>
                      {item.models.map((option) => (
                        <option
                          key={option.offeringId}
                          value={valueOf({
                            profileId: item.profileId,
                            offeringId: option.offeringId,
                          })}
                        >
                          {option.imageInput
                            ? option.label
                            : t('gameCenter.settings.modelNoVisionOption', { name: option.label })}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
            );
          })
        )}
      </div>
      <p className="gc-settings-footnote">{t('gameCenter.settings.characterModelsNote')}</p>
    </>
  );
}
