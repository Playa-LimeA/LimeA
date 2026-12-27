import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useId } from 'react';
import { ArrowUpRight, ChevronsDownUp, ChevronsUpDown, FileDiff, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FileChangeCard, FileChangeCardFile } from '../../../../shared/contracts/file-changes';
import { FileIcon } from '../../components/file-icon';
import { Button } from '../../components/ui/button';
import './file-changes.css';

export function FileChangeCounts({
  added,
  deleted,
}: {
  added: number | null;
  deleted: number | null;
}) {
  const { t } = useTranslation('shell');
  if (added === null || deleted === null)
    return (
      <span className="file-change-unavailable">{t('chat.fileChanges.countsUnavailable')}</span>
    );
  return (
    <span className="file-change-counts">
      <span className="sr-only">{t('chat.fileChanges.lineCounts', { added, deleted })}</span>
      <span className="file-change-added" aria-hidden="true">
        +{added}
      </span>
      <span className="file-change-deleted" aria-hidden="true">
        -{deleted}
      </span>
    </span>
  );
}

export function FileChangeState({ status }: { status: FileChangeCard['status'] }) {
  const { t } = useTranslation('shell');
  if (status === 'available') return null;
  return (
    <span className="file-change-state" data-status={status}>
      {t(`chat.fileChanges.status.${status}`)}
    </span>
  );
}

export function FileChangeFileState({ file }: { file: FileChangeCardFile }) {
  const { t } = useTranslation('shell');
  return (
    <>
      {file.availability !== 'available' && (
        <span className="file-change-state" data-status={file.availability}>
          {t(`chat.fileChanges.status.${file.availability}`)}
        </span>
      )}
      {file.diffAvailability !== 'ready' && (
        <span className="file-change-unavailable">{t('chat.fileChanges.snapshotUnavailable')}</span>
      )}
    </>
  );
}

export function FileChangeSummary({
  card,
  loading,
  error,
  onRetry,
  onOpenChanges,
  onOpenFileDiff,
  expanded,
  onExpandedChange,
}: {
  card: FileChangeCard | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onOpenChanges: () => void;
  onOpenFileDiff: (path: string) => void;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const { t } = useTranslation('shell');
  const filesId = useId();
  if ((!card || card.total === 0) && !error) return null;
  return (
    <section
      className="file-change-summary"
      aria-label={t('chat.fileChanges.title')}
      aria-busy={loading}
      data-status={card?.status}
    >
      {card && card.total > 0 && (
        <>
          <div className="file-change-summary-heading">
            <button
              type="button"
              className="file-change-summary-toggle"
              aria-expanded={expanded}
              aria-controls={filesId}
              onClick={() => onExpandedChange(!expanded)}
            >
              <ScrapbookIcon
                name="review"
                fallback={FileDiff}
                className="file-change-summary-icon"
                aria-hidden="true"
                strokeWidth={1.5}
              />
              <span>{t('chat.fileChanges.changed', { count: card.total })}</span>
              {expanded ? (
                <ChevronsDownUp className="file-change-chevron" aria-hidden="true" />
              ) : (
                <ChevronsUpDown className="file-change-chevron" aria-hidden="true" />
              )}
            </button>
            <FileChangeCounts added={card.netAdded} deleted={card.netDeleted} />
            <Button
              className="file-change-summary-open"
              variant="ghost"
              size="icon-sm"
              aria-label={t('chat.fileChanges.open')}
              title={t('chat.fileChanges.open')}
              onClick={onOpenChanges}
            >
              <ArrowUpRight aria-hidden="true" />
            </Button>
          </div>
          {(card.diffMissing > 0 || card.status !== 'available') && (
            <div className="file-change-summary-notes">
              <FileChangeState status={card.status} />
              {card.diffMissing > 0 && (
                <span>{t('chat.fileChanges.partialCounts', { count: card.diffMissing })}</span>
              )}
            </div>
          )}
          {expanded && (
            <div className="file-change-summary-files" id={filesId}>
              {card.files.map((file) => (
                <button
                  type="button"
                  className="file-change-file"
                  key={file.path}
                  title={file.path}
                  onClick={() => onOpenFileDiff(file.path)}
                >
                  <FileIcon path={file.path} size="var(--ui-icon-sm)" />
                  <span className="file-change-path file-change-file-label">
                    <span className="file-change-name">
                      {file.path.split(/[\\/]/).at(-1) || file.path}
                    </span>
                    <span className="file-change-location">{file.path}</span>
                    {file.sourceTasks?.length ? (
                      <span className="file-change-location">
                        {t('subagents.title')} · {file.sourceTasks.join('、')}
                      </span>
                    ) : null}
                  </span>
                  <FileChangeFileState file={file} />
                  <FileChangeCounts added={file.netAdded} deleted={file.netDeleted} />
                </button>
              ))}
              {card.files.length < card.total && (
                <Button variant="ghost" size="sm" onClick={onOpenChanges}>
                  {t('chat.fileChanges.viewAll', { count: card.total })}
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <div className="file-change-error" role="status">
          <span>{t('chat.fileChanges.loadFailed')}</span>
          <Button variant="ghost" size="xs" disabled={loading} onClick={onRetry}>
            <RefreshCw aria-hidden="true" />
            {t('chat.fileChanges.retry')}
          </Button>
        </div>
      )}
    </section>
  );
}
