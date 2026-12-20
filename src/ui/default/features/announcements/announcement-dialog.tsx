import { Clock, RefreshCw, X } from 'lucide-react';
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
  const { snapshot, transportFailed, refreshPending } = view;
  const loading =
    refreshPending || (!transportFailed && (!snapshot || snapshot.phase === 'loading'));
  const refreshDisabled = loading || (!transportFailed && snapshot?.phase === 'unavailable');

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
        <div className="announcement-dialog-cover">
          <img
            alt=""
            className="announcement-dialog-cover-image"
            decoding="async"
            height={450}
            src={announcementCover}
            width={1600}
          />
          <DialogTitle className="announcement-dialog-title" ref={heading} tabIndex={-1}>
            {t('announcements.title')}
          </DialogTitle>
          <DialogDescription className="announcement-dialog-description">
            {t('announcements.description')}
          </DialogDescription>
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
          <TornEdge />
        </div>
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

/** 封面底边的撕纸口：上层是纸纤维白边，下层与正文背景同色。 */
function TornEdge() {
  return (
    <svg
      aria-hidden="true"
      className="announcement-dialog-tear"
      preserveAspectRatio="none"
      viewBox="0 0 800 22"
    >
      <path
        className="announcement-dialog-tear-fiber"
        d="M0 17L0 6.3 8.9 7.2 18.3 8.8 22.9 4.9 34.5 6.5 40.6 11.2 48.8 10.2 57.1 8.9 62.4 8.9 74.3 8.1 84.9 9.1 89.5 9.7 98.8 6.7 103.1 10.3 111.4 9.4 123.3 9.4 135.6 7.3 146.8 7.6 159.2 10.4 164.1 5.7 170 11 177.9 8.8 184.7 8 192.1 7 201.4 8.5 213.5 9.2 225.9 10.3 238.8 9.1 244.3 10.3 257 10.6 266.1 9.4 272 10.1 281.1 6.6 285.7 10.3 298.6 5.4 309.8 7.4 315.2 6.7 326.1 10.4 330.5 8.7 334.9 9.4 341.9 10.4 354.7 8 367.7 6.8 372.4 8.6 376.7 6.1 384.3 8.7 389.7 5.1 401.6 6.8 414.2 10.5 421.6 7.7 430.3 8.9 439.6 8.4 449.2 10.8 457.8 7.6 468.3 6.3 475 11.1 483.7 8.3 487.8 7.5 497 4.9 506.5 8.8 511.1 8.8 519.3 9.1 526.4 9.3 537.1 4.9 541.6 9.1 554.3 6.4 562.4 8.6 569.3 7.1 576.1 7.2 585.4 6.7 592.8 9.7 597.1 8.4 607.7 6.8 613.7 9.9 619.9 6 627.8 9.3 632.7 6.9 639.7 10.1 647.6 10.3 653.2 7 663 10.5 671.1 6.2 676.2 8.2 681.9 10 693.4 6 699.9 10 709.7 10 716.8 5.6 723.4 9.9 729.9 7 737.6 7.5 745.3 10.7 750.7 4.8 763.2 10.4 776.1 7.6 788.6 10.7 794.6 9.6 800 8L800 17Z"
      />
      <path
        className="announcement-dialog-tear-edge"
        d="M0 22L0 10.3 8.9 11.4 18.3 13.1 22.9 9.4 34.5 10.6 40.6 15.6 48.8 13.2 57.1 12.6 62.4 13.4 74.3 12.2 84.9 13.5 89.5 12.8 98.8 10.5 103.1 13.7 111.4 13.3 123.3 13.3 135.6 10.3 146.8 11 159.2 13.9 164.1 10.1 170 15.2 177.9 12.1 184.7 12.3 192.1 10.3 201.4 12.5 213.5 12.4 225.9 13.3 238.8 13.5 244.3 13.6 257 13.9 266.1 13.9 272 14.5 281.1 10.1 285.7 14.8 298.6 9.2 309.8 11.5 315.2 10 326.1 14.9 330.5 12.8 334.9 13.9 341.9 14.9 354.7 11.5 367.7 10.4 372.4 11.9 376.7 9.3 384.3 11.8 389.7 8.6 401.6 10.8 414.2 13.5 421.6 11.8 430.3 12.5 439.6 11.9 449.2 15.1 457.8 11.3 468.3 9.8 475 14.8 483.7 12.4 487.8 10.5 497 9.5 506.5 11.9 511.1 13 519.3 13.5 526.4 12.4 537.1 9.2 541.6 12.7 554.3 10.3 562.4 11.6 569.3 10.2 576.1 10.5 585.4 11.3 592.8 13.1 597.1 12.7 607.7 11.3 613.7 14.5 619.9 9.6 627.8 12.8 632.7 10.7 639.7 14.4 647.6 13.4 653.2 11.2 663 14.7 671.1 10.6 676.2 11.2 681.9 14.5 693.4 9.1 699.9 13.5 709.7 13.9 716.8 10.1 723.4 13.4 729.9 11.5 737.6 11.4 745.3 14.2 750.7 8.3 763.2 13.7 776.1 10.7 788.6 14 794.6 13.7 800 12.6L800 22Z"
      />
    </svg>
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

  const failed = !loading && (transportFailed || snapshot?.phase === 'error');
  const unavailable = !loading && !failed && snapshot?.phase === 'unavailable';

  if (!markdown) {
    if (loading) return <AnnouncementSkeleton label={t('announcements.loading')} />;
    const kind = failed ? 'failed' : unavailable ? 'unavailable' : 'empty';
    return (
      <div className="announcement-dialog-empty" data-kind={kind} role="status">
        <FlightMark landed={kind === 'failed'} />
        <p className="announcement-dialog-empty-title">{t(`announcements.${kind}`)}</p>
        <p className="announcement-dialog-empty-hint">{t(`announcements.${kind}Hint`)}</p>
        {failed && (
          <Button onClick={() => void refresh()} size="sm" type="button" variant="outline">
            {t('announcements.retry')}
          </Button>
        )}
      </div>
    );
  }

  const stale = failed || unavailable;
  const fetchedAt = snapshot?.content?.fetchedAt;
  const time =
    stale && fetchedAt
      ? new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(new Date(fetchedAt))
      : '';

  return (
    <div
      aria-label={t('announcements.body')}
      className="announcement-dialog-body"
      ref={body}
      role="region"
      tabIndex={0}
    >
      {stale && (
        <p className="announcement-dialog-notice" role="status">
          <Clock aria-hidden="true" className="size-icon-sm" />
          <span>
            {t(failed ? 'announcements.cached' : 'announcements.cachedUnavailable', { time })}
          </span>
        </p>
      )}
      <Suspense fallback={<AnnouncementSkeleton bare label={t('announcements.loadingBody')} />}>
        <AnnouncementMarkdown
          acknowledge={acknowledge}
          attempted={attempted}
          markdown={markdown}
          noticeRevision={noticeRevision}
        />
      </Suspense>
    </div>
  );
}

function AnnouncementSkeleton({ bare = false, label }: { bare?: boolean; label: string }) {
  return (
    <div
      aria-label={label}
      className="announcement-dialog-skeleton"
      data-bare={bare || undefined}
      role="status"
    >
      <i />
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}

/** 沿用封面里的虚线航线与纸飞机；获取失败时纸飞机落地。 */
function FlightMark({ landed }: { landed: boolean }) {
  return (
    <svg aria-hidden="true" className="announcement-dialog-flight" fill="none" viewBox="0 0 88 40">
      <path
        className="announcement-dialog-flight-route"
        d={landed ? 'M4 30C20 34 30 10 46 18S58 28 64 22' : 'M4 30C20 34 30 10 46 18S62 34 70 14'}
      />
      <path
        className="announcement-dialog-flight-plane"
        d={landed ? 'M66 30L82 26 74 38 72 32ZM72 32L82 26' : 'M70 14L84 6 79 22 74 17ZM74 17L84 6'}
      />
    </svg>
  );
}

function markAnnouncementDates(container: HTMLElement): void {
  const dateParagraphs = new Set<Element>();
  const dateEmphases = new Set<Element>();
  for (const heading of container.querySelectorAll('h1, h2')) {
    const sibling = heading.nextElementSibling;
    if (!sibling || sibling.tagName !== 'P') continue;
    let onlyEm: Element | null = null;
    let valid = true;
    for (const node of sibling.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()) continue;
      if (node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === 'EM' && !onlyEm) {
        onlyEm = node as Element;
      } else {
        valid = false;
        break;
      }
    }
    if (valid && onlyEm) {
      dateParagraphs.add(sibling);
      dateEmphases.add(onlyEm);
    }
  }
  for (const element of container.querySelectorAll('.announcement-dialog-date')) {
    if (!dateParagraphs.has(element)) element.classList.remove('announcement-dialog-date');
  }
  for (const element of container.querySelectorAll('.announcement-dialog-date-em')) {
    if (!dateEmphases.has(element)) element.classList.remove('announcement-dialog-date-em');
  }
  for (const element of dateParagraphs) {
    if (!element.classList.contains('announcement-dialog-date')) {
      element.classList.add('announcement-dialog-date');
    }
  }
  for (const element of dateEmphases) {
    if (!element.classList.contains('announcement-dialog-date-em')) {
      element.classList.add('announcement-dialog-date-em');
    }
  }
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
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (noticeRevision === undefined || attempted.current === noticeRevision) return;
    attempted.current = noticeRevision;
    void acknowledge(noticeRevision);
  }, [acknowledge, attempted, noticeRevision]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    markAnnouncementDates(container);
    const observer = new MutationObserver(() => markAnnouncementDates(container));
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [markdown.language, markdown.text]);

  return (
    <div lang={markdown.language} ref={containerRef}>
      <AssistantMarkdown
        className="announcement-dialog-markdown"
        content={markdown.text}
        externalMedia={false}
        streaming={false}
      />
    </div>
  );
}
