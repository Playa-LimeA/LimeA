import { RefreshCw, X } from 'lucide-react';
import { Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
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
  const loading =
    view.refreshPending ||
    (!view.transportFailed && (!view.snapshot || view.snapshot.phase === 'loading'));
  const refreshDisabled =
    loading || (!view.transportFailed && view.snapshot?.phase === 'unavailable');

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
          <DialogTitle ref={heading} tabIndex={-1}>
            {t('announcements.title')}
          </DialogTitle>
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
        <DialogDescription className="sr-only">{t('announcements.description')}</DialogDescription>
        <AnnouncementDialogBody
          acknowledge={acknowledge}
          loading={loading}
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
  loading,
  open,
  refresh,
  view,
}: Pick<AnnouncementDialogProps, 'acknowledge' | 'open' | 'refresh' | 'view'> & {
  loading: boolean;
}) {
  const { t, i18n } = useTranslation('shell');
  const { snapshot, transportFailed } = view;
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
      {status && (
        <div className="announcement-dialog-status">
          <p role="status">{status}</p>
          {failed && !markdown && (
            <Button onClick={() => void refresh()} size="sm" type="button" variant="outline">
              {t('announcements.retry')}
            </Button>
          )}
        </div>
      )}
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
        !status && (
          <p role="status">{t(loading ? 'announcements.loading' : 'announcements.empty')}</p>
        )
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
      <AssistantMarkdown content={markdown.text} externalMedia={false} streaming={false} />
    </div>
  );
}
