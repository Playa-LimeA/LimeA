import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import type { FavoriteCharacterUsage } from '../../../../shared/contracts/usage-stats';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { CharacterWorkIcon } from '../../components/character-work-icon';
import { formatTokenCompact } from './usage-stats-view-model';
import { ProfileRanking } from './profile-ranking';

export function FavoriteCharacters({
  characters,
  services,
}: {
  characters: FavoriteCharacterUsage[];
  services: Pick<CharacterLibraryApi, 'getCharacterWorkIcon'>;
}) {
  const { t, i18n } = useTranslation('shell');
  return (
    <ProfileRanking
      title={t('settings.profilePage.favoriteCharacters')}
      metric={t('settings.profilePage.characterTokens')}
      rows={characters.map((character) => ({
        key: character.characterId,
        name: character.name ?? t('settings.profilePage.deletedCharacter'),
        icon: (
          <CharacterAvatar
            className="profile-favorite-avatar"
            src={characterAvatarUrl({ mode: 'custom', avatar: character.avatar })}
          />
        ),
        detail: character.work && (
          <span className="profile-favorite-work">
            <CharacterWorkIcon services={services} workId={character.work.id} />
            <bdi>{character.work.name}</bdi>
          </span>
        ),
        value: formatTokenCompact(character.totalTokens),
        exactValue: character.totalTokens.toLocaleString(i18n.language),
      }))}
    />
  );
}
