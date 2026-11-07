import { useEffect, useState } from 'react';
import { ArrowLeft, Download, ExternalLink, LoaderCircle, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterLibraryApi } from '../../../../shared/contracts/character-library';
import {
  characterMarketIssueUrl,
  type CharacterMarketDetail,
  type CharacterMarketWork,
} from '../../../../shared/contracts/character-market';
import { Button } from '../../components/ui/button';
import { CharacterMarketComments } from './character-market-comments';
import { CharacterMarketLike } from './character-market-like';

type Character = CharacterMarketWork['characters'][number];
type DetailState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; detail: CharacterMarketDetail };
export function CharacterMarketDetailPage({
  services,
  work,
  character,
  busy,
  refreshing,
  onBack,
  onInstall,
}: {
  services: CharacterLibraryApi;
  work: CharacterMarketWork;
  character: Character;
  busy: boolean;
  refreshing: boolean;
  onBack: () => void;
  onInstall: () => void;
}) {
  const { t } = useTranslation('shell');
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [latestIssue, setLatestIssue] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void services
      .getCharacterMarketDetail({
        workId: work.id,
        characterId: character.id,
        sha256: character.sha256,
      })
      .then((detail) => {
        if (active) setState({ status: 'ready', detail });
      })
      .catch(() => {
        if (active) setState({ status: 'error' });
      });
    return () => {
      active = false;
    };
  }, [services, work.id, character.id, character.sha256, attempt]);
  const detail = state.status === 'ready' ? state.detail : null;
  const issueNumber = latestIssue === undefined ? detail?.issueNumber : latestIssue;
  const issueUrl =
    detail && issueNumber ? characterMarketIssueUrl(detail.communitySource, issueNumber) : null;
  return (
    <div className="character-market-detail">
      <Button variant="ghost" size="sm" className="character-market-back" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        {t('settings.marketBackToCharacters')}
      </Button>
      {state.status === 'loading' ? (
        <div role="status" aria-busy="true" className="character-market-loading">
          {t('settings.marketDetailLoading')}
        </div>
      ) : state.status === 'error' ? (
        <div role="alert" className="character-market-detail-error">
          <p>{t('settings.marketDetailFailed')}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setState({ status: 'loading' });
              setAttempt((value) => value + 1);
            }}
          >
            {t('settings.marketRetry')}
          </Button>
        </div>
      ) : (
        detail && (
          <>
            <div className="character-market-detail-layout">
              <div className="character-market-detail-cover">
                {detail.cover ? (
                  <img src={detail.cover} alt="" />
                ) : (
                  <UserRound aria-hidden="true" />
                )}
              </div>
              <div className="character-market-detail-content">
                <p className="character-market-detail-work">{work.name}</p>
                <div className="character-market-detail-heading">
                  {detail.avatar && <img src={detail.avatar} alt="" />}
                  <h2>{detail.name}</h2>
                </div>
                <p className="character-market-detail-description">
                  {detail.description || t('settings.marketNoDescription')}
                </p>
                {detail.tags.length > 0 && (
                  <ul className="character-market-detail-tags">
                    {detail.tags.map((tag, index) => (
                      <li key={`${tag}-${index}`}>{tag}</li>
                    ))}
                  </ul>
                )}
                <dl className="character-market-detail-meta">
                  <div>
                    <dt>{t('settings.marketVersion')}</dt>
                    <dd>{detail.version}</dd>
                  </div>
                  <div>
                    <dt>{t('settings.marketWorldbook')}</dt>
                    <dd>
                      {t('settings.marketWorldbookCount', { count: detail.worldbookEntryCount })}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('settings.marketExamples')}</dt>
                    <dd>{t('settings.marketFilesCount', { count: detail.exampleFileCount })}</dd>
                  </div>
                </dl>
                <div className="character-market-detail-actions">
                  <Button disabled={character.installed || busy || refreshing} onClick={onInstall}>
                    {character.installed ? null : busy ? (
                      <LoaderCircle className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Download aria-hidden="true" />
                    )}
                    {character.installed
                      ? t('settings.marketInstalled')
                      : busy
                        ? t('settings.marketInstalling')
                        : t('settings.marketInstall')}
                  </Button>
                  {issueUrl && issueNumber && (
                    <CharacterMarketLike
                      services={services}
                      workId={work.id}
                      characterId={character.id}
                      sha256={character.sha256}
                      issueNumber={issueNumber}
                      issueUrl={issueUrl}
                    />
                  )}
                  {issueUrl && (
                    <Button asChild variant="outline">
                      <a href={issueUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink aria-hidden="true" />
                        {t('settings.marketGoToComments')}
                      </a>
                    </Button>
                  )}
                  {detail.author &&
                    (detail.authorUrl ? (
                      <Button asChild variant="outline">
                        <a href={detail.authorUrl} target="_blank" rel="noopener noreferrer">
                          <UserRound aria-hidden="true" />
                          {t('settings.marketAuthor', { author: detail.author })}
                        </a>
                      </Button>
                    ) : (
                      <span className="character-market-detail-author">
                        {t('settings.marketAuthor', { author: detail.author })}
                      </span>
                    ))}
                </div>
              </div>
            </div>
            <CharacterMarketComments
              services={services}
              workId={work.id}
              characterId={character.id}
              sha256={character.sha256}
              onIssueNumber={setLatestIssue}
            />
          </>
        )
      )}
    </div>
  );
}
