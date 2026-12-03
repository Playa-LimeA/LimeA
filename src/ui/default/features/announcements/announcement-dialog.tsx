import { RefreshCw, X } from 'lucide-react';
import { Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import announcementCover from '../../assets/profile-covers/03-clover-letter.webp';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog';
import { AssistantMarkdown } from '../chat/assistant-markdown';
import { selectAnnouncementMarkdown, type AnnouncementViewState } from './announcement-store';
import './announcement-dialog.css';

interface AnnouncementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: RefObject<HTMLButtonElement | null>;
  view: AnnouncementViewState;
  refresh: () => Promise<void>;
  acknowledge: (noticeRevision: number) => Promise<void>;
}

export function AnnouncementDialog({
  open,
  onOpenChange,
  trigger,
  view,
  refresh,
  acknowledge,
}: AnnouncementDialogProps) {
  const { t } = useTranslation('shell');
  const heading = useRef<HTMLHeadingElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="announcement-dialog"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          if (heading.current) {
            event.preventDefault();
            heading.current.focus({ preventScroll: true });
          }
        }}
        onCloseAutoFocus={(event) => {
          if (trigger.current?.isConnected) {
            event.preventDefault();
            trigger.current.focus({ preventScroll: true });
          }
        }}
      >
        <div className="announcement-dialog-header">
          <img
            alt=""
            className="announcement-dialog-cover"
            decoding="async"
            height={450}
            src={announcementCover}
            width={1600}
          />
          <DialogTitle className="announcement-dialog-title" ref={heading} tabIndex={-1}>
            {t('announcements.title')}
          </DialogTitle>
        </div>
        <DialogDescription className="sr-only">{t('announcements.description')}</DialogDescription>
        <AnnouncementDialogBody
          acknowledge={acknowledge}
          open={open}
          refresh={refresh}
          view={view}
        />
      </DialogContent>
    </Dialog>
  );
}

function AnnouncementDialogBody({
  acknowledge,
  open,
  refresh,
  view,
}: Pick<AnnouncementDialogProps, 'acknowledge' | 'open' | 'refresh' | 'view'>) {
  const { t, i18n } = useTranslation('shell');
  const { snapshot, transportFailed, refreshPending } = view;
  const loading =
    refreshPending || (!transportFailed && (!snapshot || snapshot.phase === 'loading'));
  const refreshDisabled = loading || (!transportFailed && snapshot?.phase === 'unavailable');
  const markdown = selectAnnouncementMarkdown(
    snapshot?.content,
    Boolean(i18n.resolvedLanguage?.startsWith('en')),
  );
  const attempted = useRef<number | undefined>(undefined);
  const body = useRef<HTMLDivElement>(null);
  const noticeRevision =
    open && markdown && snapshot?.unread ? snapshot.content?.noticeRevision : undefined;

  useLayoutEffect(() => {
    body.current?.scrollTo(0, 0);
  }, [markdown?.text]);

  useEffect(() => {
    if (!open) attempted.current = undefined;
  }, [open]);

  const failed = transportFailed || snapshot?.phase === 'error';
  const unavailable = snapshot?.phase === 'unavailable';
  let status: string | undefined;
  if (!loading) {
    if (failed) status = t(markdown ? 'announcements.cached' : 'announcements.failed');
    else if (unavailable)
      status = t(markdown ? 'announcements.cachedUnavailable' : 'announcements.unavailable');
  }

  return (
    <div className="announcement-dialog-content">
      <div className="announcement-dialog-toolbar">
        {markdown && status && (
          <p className="announcement-dialog-status" role="status">
            {status}
          </p>
        )}
        <div className="announcement-dialog-actions">
          <Button
            aria-disabled={refreshDisabled}
            aria-label={t('announcements.refresh')}
            onClick={() => {
              if (!refreshDisabled) void refresh();
            }}
            size="icon-sm"
            title={t('announcements.refresh')}
            type="button"
            variant="ghost"
          >
            <RefreshCw
              aria-hidden="true"
              className={loading ? 'motion-safe:animate-spin' : undefined}
            />
          </Button>
          <DialogClose asChild>
            <Button
              aria-label={t('announcements.close')}
              size="icon-sm"
              title={t('announcements.close')}
              type="button"
              variant="ghost"
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>
      </div>
      {markdown ? (
        <div
          aria-label={t('announcements.body')}
          className="announcement-dialog-body"
          ref={body}
          role="region"
          tabIndex={0}
        >
          <Suspense fallback={<p role="status">{t('announcements.loadingBody')}</p>}>
            <AnnouncementMarkdown
              acknowledge={acknowledge}
              attempted={attempted}
              markdown={markdown}
              noticeRevision={noticeRevision}
            />
          </Suspense>
        </div>
      ) : (
        <div className="announcement-dialog-placeholder">
          <p role="status">
            {status ?? t(loading ? 'announcements.loading' : 'announcements.empty')}
          </p>
          {failed && !loading && (
            <Button onClick={() => void refresh()} size="sm" type="button" variant="outline">
              {t('announcements.retry')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function AnnouncementMarkdown({
  acknowledge,
  attempted,
  markdown,
  noticeRevision,
}: {
  acknowledge: AnnouncementDialogProps['acknowledge'];
  attempted: RefObject<number | undefined>;
  markdown: NonNullable<ReturnType<typeof selectAnnouncementMarkdown>>;
  noticeRevision: number | undefined;
}) {
  useEffect(() => {
    if (noticeRevision === undefined || attempted.current === noticeRevision) return;
    attempted.current = noticeRevision;
    void acknowledge(noticeRevision);
  }, [acknowledge, attempted, noticeRevision]);

  return (
    <div lang={markdown.language}>
      <AssistantMarkdown
        className="announcement-dialog-markdown"
        content={markdown.text}
        externalMedia={false}
        streaming={false}
      />
    </div>
  );
}
