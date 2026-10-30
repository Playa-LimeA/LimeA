import { useEffect, useRef, useState } from 'react';
import { ThumbsUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';

export function CharacterMarketLike({
  services,
  workId,
  characterId,
  sha256,
  issueNumber,
}: {
  services: CharacterLibraryApi;
  workId: string;
  characterId: string;
  sha256: string;
  issueNumber: number;
}) {
  const { t } = useTranslation('shell');
  const [value, setValue] = useState<{ issueNumber: number; count: number } | null>(null);
  const awaitingReturn = useRef(false);
  useEffect(() => {
    let active = true;
    let sequence = 0;
    const load = (refresh: boolean) => {
      const request = ++sequence;
      void services
        .getCharacterMarketLikes({ workId, characterId, sha256, refresh })
        .then((result) => {
          if (active && request === sequence) setValue(result);
        })
        .catch(() => {
          if (active && request === sequence) setValue(null);
        });
    };
    const onFocus = () => {
      if (!awaitingReturn.current) return;
      awaitingReturn.current = false;
      load(true);
    };
    load(false);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [services, workId, characterId, sha256, issueNumber]);
  const count = value && value.issueNumber === issueNumber ? value.count : null;
  return (
    <Button asChild variant="outline">
      <a
        href={`https://github.com/Playa-0v0/LimeA-Characters/issues/${issueNumber}`}
        target="_blank"
        rel="noopener noreferrer"
        title={t('settings.marketLikeHint')}
        onClick={() => {
          awaitingReturn.current = true;
        }}
      >
        <ThumbsUp aria-hidden="true" />
        {t('settings.marketGoToLike')}
        {count !== null && (
          <span
            className="character-market-like-count"
            aria-label={t('settings.marketLikeCount', { count })}
          >
            {count}
          </span>
        )}
      </a>
    </Button>
  );
}
