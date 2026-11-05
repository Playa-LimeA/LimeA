import { useEffect, useState } from 'react';
import { UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import type {
  CharacterMarketComment,
  CharacterMarketFeedback,
} from '../../../../shared/contracts/character-market';
import { Button } from '../../components/ui/button';
import { useMarketFeedback } from './use-market-feedback';

type Status = 'loading' | 'ready' | 'error' | 'unavailable';
export function CharacterMarketComments({
  services,
  workId,
  characterId,
  sha256,
  onIssueNumber,
}: {
  services: CharacterLibraryApi;
  workId: string;
  characterId: string;
  sha256: string;
  onIssueNumber: (value: number | null) => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const [comments, setComments] = useState<CharacterMarketComment[]>([]);
  const [status, setStatus] = useState<Status>('loading');
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [feedback, setFeedback] = useState<CharacterMarketFeedback>({});
  const { message, retryBlocked } = useMarketFeedback(feedback.problem, feedback.cachedAt);
  useEffect(() => {
    let active = true;
    void services
      .getCharacterMarketComments({ workId, characterId, sha256, page })
      .then((result) => {
        if (!active) return;
        setFeedback(result);
        onIssueNumber(result.issueNumber);
        if (!result.configured) {
          setStatus('unavailable');
          return;
        }
        setComments((current) =>
          page === 1
            ? result.comments
            : [
                ...current,
                ...result.comments.filter((item) => !current.some((old) => old.id === item.id)),
              ],
        );
        setHasNext(result.hasNext);
        setStatus(result.problem ? 'error' : 'ready');
      })
      .catch(() => {
        if (active) {
          setFeedback({});
          setStatus('error');
        }
      });
    return () => {
      active = false;
    };
  }, [services, workId, characterId, sha256, page, attempt, onIssueNumber]);
  return (
    <section
      className="character-market-comments"
      aria-labelledby="character-market-comments-heading"
    >
      <header className="character-market-comments-heading">
        <h3 id="character-market-comments-heading">{t('settings.marketComments')}</h3>
        {status === 'ready' && <span>{t('settings.marketCommentsSource')}</span>}
      </header>
      {status === 'unavailable' ? (
        <p className="character-market-comments-message">
          {t('settings.marketCommentsUnavailable')}
        </p>
      ) : (
        <>
          {comments.length > 0 && (
            <ul className="character-market-comment-list">
              {comments.map((comment) => (
                <li key={comment.id} className="character-market-comment">
                  <span className="character-market-comment-avatar">
                    <UserRound aria-hidden="true" />
                  </span>
                  <div className="character-market-comment-body">
                    <div className="character-market-comment-header">
                      <strong>{comment.author || t('settings.marketCommentDeletedUser')}</strong>
                      <time dateTime={comment.createdAt}>
                        {new Intl.DateTimeFormat(i18n.language, {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        }).format(new Date(comment.createdAt))}
                      </time>
                    </div>
                    <p>{comment.text}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {status === 'loading' && (
            <p role="status" className="character-market-comments-message">
              {t('settings.marketCommentsLoading')}
            </p>
          )}
          {status === 'error' && (
            <div role="alert" className="character-market-comments-error">
              <span>{message || t('settings.marketCommentsFailed')}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={retryBlocked}
                onClick={() => {
                  setStatus('loading');
                  setAttempt((value) => value + 1);
                }}
              >
                {t('settings.marketRetry')}
              </Button>
            </div>
          )}
          {status === 'ready' && !comments.length && (
            <p className="character-market-comments-message">{t('settings.marketCommentsEmpty')}</p>
          )}
          {status === 'ready' && hasNext && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setStatus('loading');
                setPage((value) => value + 1);
              }}
            >
              {t('settings.marketCommentsMore')}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
