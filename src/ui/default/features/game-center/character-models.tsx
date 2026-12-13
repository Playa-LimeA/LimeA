import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Select, type SelectOption } from '../../components/ui/select';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  GameCharacterModels,
  GameCharacterOption,
} from '../../../../shared/contracts/game-center';

/** Radix 的选项值不能为空字符串，“跟随当前聊天模型”用一个占位值。 */
const DEFAULT_VALUE = 'default';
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
  // 选项按档案排列，档案名放在说明行里，同名模型也能分清来自哪个档案。
  const options: SelectOption[] = [
    {
      value: DEFAULT_VALUE,
      label: t('gameCenter.settings.modelFollowsChat'),
      description: fallback?.label ?? t('gameCenter.settings.modelDefaultNone'),
    },
    ...(models?.profiles ?? []).flatMap((item) =>
      item.models.map((option) => ({
        value: valueOf({ profileId: item.profileId, offeringId: option.offeringId }),
        label: option.imageInput
          ? option.label
          : t('gameCenter.settings.modelNoVisionOption', { name: option.label }),
        description: item.name,
      })),
    ),
  ];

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
                <span className="gc-model-name" id={`${id}-label`}>
                  {character.name}
                  <span className="gc-model-source">
                    {profile
                      ? t('gameCenter.settings.modelFromProfile', { name: profile.name })
                      : t('gameCenter.settings.modelFollowsChat')}
                  </span>
                  {vision === false && (
                    <span className="gc-model-warning">{t('gameCenter.settings.noVision')}</span>
                  )}
                </span>
                <Select
                  aria-labelledby={`${id}-label`}
                  className="gc-model-select"
                  contentClassName="gc-model-select-content"
                  disabled={saving === character.characterId}
                  id={id}
                  onValueChange={(next) =>
                    void change(character.characterId, next === DEFAULT_VALUE ? '' : next)
                  }
                  options={options}
                  value={valueOf(selection) || DEFAULT_VALUE}
                />
              </div>
            );
          })
        )}
      </div>
      <p className="gc-settings-footnote">{t('gameCenter.settings.characterModelsNote')}</p>
    </>
  );
}
