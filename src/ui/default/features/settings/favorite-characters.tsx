import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import type { FavoriteCharacterUsage } from '../../../../shared/contracts/usage-stats';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { CharacterWorkIcon } from '../../components/character-work-icon';
import { formatTokenCompact } from './usage-stats-view-model';

export function FavoriteCharacters({
  characters,
  services,
}: {
  characters: FavoriteCharacterUsage[];
  services: Pick<CharacterLibraryApi, 'getCharacterWorkIcon'>;
}) {
  const { t, i18n } = useTranslation('shell');
  const titleId = useId();
  return (
    <section className="profile-section" aria-labelledby={titleId}>
      <h3 className="usage-section-title" id={titleId}>
        {t('settings.profilePage.favoriteCharacters')}
      </h3>
      <ol className="profile-characters">
        {characters.map((character) => (
          <li key={character.characterId} className="profile-character">
            <CharacterAvatar
              className="profile-character-avatar"
              src={characterAvatarUrl({ mode: 'custom', avatar: character.avatar })}
            />
            <strong className="profile-character-name">
              <bdi>{character.name ?? t('settings.profilePage.deletedCharacter')}</bdi>
            </strong>
            <span className="profile-character-meta">
              {character.work && (
                <span className="profile-character-work">
                  <CharacterWorkIcon services={services} workId={character.work.id} />
                  <bdi>{character.work.name}</bdi>
                </span>
              )}
              <span
                className="profile-character-tokens"
                title={`${t('settings.profilePage.characterTokens')} ${character.totalTokens.toLocaleString(i18n.language)}`}
              >
                {formatTokenCompact(character.totalTokens)}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
