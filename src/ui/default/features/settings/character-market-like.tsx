import { useEffect, useId, useRef, useState } from 'react';
import { ThumbsUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import {
  CHARACTER_MARKET_REPOSITORY,
  type CharacterMarketLikes,
} from '../../../../shared/contracts/character-market';
import { Button } from '../../components/ui/button';
import { useMarketFeedback } from './use-market-feedback';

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
  const [value, setValue] = useState<CharacterMarketLikes>(null);
  const [failed, setFailed] = useState(false);
  const noticeId = useId();
  const { message } = useMarketFeedback(failed ? undefined : value?.problem, value?.cachedAt);
  const notice = failed ? t('settings.marketLikesFailed') : message;
  const awaitingReturn = useRef(false);
  useEffect(() => {
    let active = true;
    let sequence = 0;
    const load = (refresh: boolean) => {
      const request = ++sequence;
      void services
        .getCharacterMarketLikes({ workId, characterId, sha256, refresh })
        .then((result) => {
          if (active && request === sequence) {
            setValue(result);
            setFailed(false);
          }
        })
        .catch(() => {
          if (active && request === sequence) setFailed(true);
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
    <span className="character-market-like">
      <Button asChild variant="outline">
        <a
          href={`${CHARACTER_MARKET_REPOSITORY}/issues/${issueNumber}`}
          target="_blank"
          rel="noopener noreferrer"
          title={t('settings.marketLikeHint')}
          aria-describedby={notice ? noticeId : undefined}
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
      {notice && (
        <span id={noticeId} role="status" className="character-market-like-notice">
          {notice}
        </span>
      )}
    </span>
  );
}
