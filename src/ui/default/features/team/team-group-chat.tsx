import type { DesktopApi } from '../../../../shared/contracts/app';
import { ConnectionApprovalCard } from '../chat/connection-approval-card';
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CalendarClock, Reply, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TeamGroupDepartment, TeamGroupReply } from '../../../../shared/contracts/team-group';
import { TeamAvatar, type TeamPerson } from './team-conversations';
import type { GroupQuote } from './team-group-draft';
import { TeamGroupComposer } from './team-group-composer';
import { TeamReplyDots } from './team-reply-indicator';
import { TeamAutomationReceipt } from './team-automation-receipt';
import type { useTeamGroupChat } from './use-team-group-chat';
import { SpeechGroupReader } from '../speech/speech-group-reader';
import { teamGroupTimeline } from './team-group-timeline';
import './team-group-chat.css';

const fifteenMinutes = 15 * 60 * 1000;
const speakerHues = [18, 38, 102, 162, 194, 233, 273, 323];

const actionErrors = {
  'team-group-audience-changed': 'chat.team.groupChat.audienceChanged',
  'team-group-members-changed': 'chat.team.groupChat.audienceChanged',
  'team-group-reply-mode-changed': 'chat.team.groupChat.replyModeChanged',
  'team-group-invalid-member': 'chat.team.groupChat.invalidMember',
  'team-group-invalid-reference': 'chat.team.groupChat.invalidReference',
  'team-group-reference-invalid': 'chat.team.groupChat.invalidReference',
  'team-group-input-too-large': 'chat.team.groupChat.inputTooLarge',
  'team-group-guidance-target-changed': 'chat.team.groupChat.guidanceTargetChanged',
  'team-group-request-conflict': 'chat.team.groupChat.requestConflict',
  'team-group-busy': 'chat.team.groupChat.busy',
  'conversation-storage-failed': 'chat.team.groupChat.unconfirmed',
  'send-unconfirmed': 'chat.team.groupChat.sendUnconfirmed',
} as const;

const replyStates = {
  stopping: 'chat.team.groupChat.stopping',
  unconfirmed: 'chat.team.groupChat.unconfirmed',
  paused: 'chat.team.groupChat.paused',
  failed: 'chat.team.replyFailed',
  cancelled: 'chat.team.groupChat.cancelled',
  interrupted: 'chat.team.groupChat.interrupted',
} as const;

function formatReplyTools(
  tools: NonNullable<TeamGroupReply['tools']>,
  toolCalls: number | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
) {
  const shown = tools.slice(0, 4);
  const shownCalls = shown.reduce((sum, item) => sum + item.count, 0);
  const total = toolCalls ?? shownCalls;
  const items = shown
    .map((item) => {
      if (item.status === 'call-failed')
        return t('chat.team.groupChat.toolFailed', { title: item.title });
      if (item.status === 'call-cancelled')
        return t('chat.team.groupChat.toolCancelled', { title: item.title });
      if (item.status === 'outcome-unknown')
        return t('chat.team.groupChat.toolUnknown', { title: item.title });
      return item.title;
    })
    .join(t('chat.team.groupChat.toolSeparator'));
  const hasMore = tools.length > 4 || total > shownCalls;
  return t(hasMore ? 'chat.team.groupChat.toolLineMore' : 'chat.team.groupChat.toolLine', {
    count: total,
    items,
  });
}

function speakerColor(id: string): CSSProperties {
  let hash = 0;
  for (const char of id) hash = (Math.imul(31, hash) + char.charCodeAt(0)) >>> 0;
  return { '--team-speaker-hue': speakerHues[hash % speakerHues.length] } as CSSProperties;
}

function replyStatus(reply: TeamGroupReply) {
  if (reply.status === 'completed' || reply.status === 'running' || reply.status === 'queued')
    return null;
  if (reply.status === 'failed') {
    if (
      reply.errorCode === 'team-group-model-unavailable' ||
      reply.errorCode === 'model-unavailable' ||
      reply.errorCode === 'model-not-configured'
    )
      return 'chat.team.groupChat.modelUnavailable';
    if (reply.errorCode === 'context-history-too-large')
      return 'chat.team.groupChat.contextTooLarge';
  }
  return replyStates[reply.status];
}

function needsTimestamp(time: number, previous: number | undefined) {
  return (
    previous === undefined ||
    time - previous >= fifteenMinutes ||
    new Date(time).toDateString() !== new Date(previous).toDateString()
  );
}

interface TeamGroupChatProps {
  services: DesktopApi;
  active?: boolean;
  department: TeamGroupDepartment;
  chat: ReturnType<typeof useTeamGroupChat>;
  people: TeamPerson[];
  positions: Record<string, string>;
  navigation: { roomId: string; messageId: string } | null;
  onOpenAutomation: (id: string) => void;
  onOpenModels: () => void;
}

export function TeamGroupChat({
  services,
  active = true,
  department,
  chat,
  people,
  positions,
  navigation,
  onOpenAutomation,
  onOpenModels,
}: TeamGroupChatProps) {
  const { t, i18n } = useTranslation('shell');
  const [focus, setFocus] = useState(0);
  const timeline = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const handled = useRef<typeof navigation>(null);
  const messages = chat.room?.messages;
  const dateTime = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }),
    [i18n.language],
  );
  const quoted = useMemo(() => {
    const quotes = new Map<string, GroupQuote>();
    for (const message of messages ?? []) {
      quotes.set(message.id, {
        id: message.id,
        text: message.schedule?.title ?? message.text,
        ...(message.schedule ? { scheduled: true } : {}),
      });
      for (const reply of message.replies) {
        if (reply.status === 'completed' && reply.text)
          quotes.set(reply.id, {
            id: reply.id,
            text: reply.text,
            member: { id: reply.characterId, name: reply.authorName },
          });
      }
    }
    return quotes;
  }, [messages]);
  useLayoutEffect(() => {
    const element = timeline.current;
    if (!element) return;
    if (navigation?.roomId === department.id && handled.current !== navigation) {
      const target = element.querySelector<HTMLElement>(
        `[data-group-message-id="${CSS.escape(navigation.messageId)}"]`,
      );
      if (target) {
        const targetRect = target.getBoundingClientRect();
        const timelineRect = element.getBoundingClientRect();
        element.scrollTop +=
          targetRect.top - timelineRect.top - (element.clientHeight - targetRect.height) / 2;
        target.focus({ preventScroll: true });
        follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 48;
        handled.current = navigation;
        return;
      }
    }
    if (follow.current) element.scrollTop = element.scrollHeight;
  }, [messages, navigation, department.id]);

  const eligibleIds = department.eligibleMemberIds;
  const members = eligibleIds.flatMap((id) => {
    const person = people.find((member) => member.id === id);
    return person ? [{ ...person, position: positions[id] ?? '' }] : [];
  });
  const batch = chat.room?.batch;
  const verify = chat.unconfirmed;
  const guidanceMode = !!batch || !!chat.draft.guidanceTarget;
  const composerDisabled =
    !chat.room ||
    chat.pending ||
    verify ||
    batch?.status === 'stopping' ||
    batch?.status === 'unconfirmed';
  const target = batch
    ? { roomId: department.id, batchId: batch.id, generation: batch.generation }
    : null;
  const errorKey = chat.error
    ? (actionErrors[chat.error as keyof typeof actionErrors] ?? 'chat.team.groupChat.actionError')
    : null;

  function renderQuote(quote: GroupQuote) {
    return (
      <div className="team-group-quote">
        <span>{quoteAuthor(quote)}</span>
        <span>{quote.text}</span>
      </div>
    );
  }

  function quoteAuthor(quote: GroupQuote) {
    return (
      quote.member?.name ??
      t(quote.scheduled ? 'chat.team.groupChat.scheduleSource' : 'chat.team.groupChat.you')
    );
  }

  function quoteButton(id: string) {
    const quote = quoted.get(id);
    if (!quote || guidanceMode) return null;
    const label = t('chat.team.groupChat.replyTo', {
      name: quoteAuthor(quote),
    });
    return (
      <button
        type="button"
        className="team-group-icon-button team-group-reply-button"
        aria-label={label}
        title={label}
        onClick={() => {
          chat.setDraft({
            ...chat.draft,
            quote,
            quoteDelivery:
              quote.member && eligibleIds.includes(quote.member.id) ? 'member' : 'default',
            revision: chat.draft.revision + 1,
          });
          setFocus((value) => value + 1);
        }}
      >
        <Reply size={15} aria-hidden="true" />
      </button>
    );
  }

  const timelineEntries = useMemo(() => teamGroupTimeline(messages), [messages]);

  return (
    <>
      {active && <SpeechGroupReader roomId={department.id} messages={messages} />}
      <div
        className="team-timeline"
        ref={timeline}
        onScroll={(event) => {
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 48;
        }}
      >
        <div className="team-transcript team-group-transcript">
          {!chat.room ? (
            <div className="team-conversation-start" role="status">
              {chat.failed ? (
                <button type="button" className="team-note-button" onClick={chat.refresh}>
                  {t('chat.team.retry')}
                </button>
              ) : (
                t('chat.team.loading')
              )}
            </div>
          ) : !messages?.length ? (
            <p className="team-conversation-start">
              {t('chat.team.groupStart', { name: department.name })}
            </p>
          ) : null}
          <div role="log" aria-label={t('chat.team.messages')} className="team-message-log">
            {timelineEntries.map((entry) => {
              if (entry.kind === 'message') {
                const { message, previousMessageAt } = entry;
                const quote = message.replyToId ? quoted.get(message.replyToId) : undefined;
                return (
                  <Fragment key={message.id}>
                    {needsTimestamp(message.createdAt, previousMessageAt) && (
                      <time
                        className="team-date"
                        dateTime={new Date(message.createdAt).toISOString()}
                      >
                        {dateTime.format(message.createdAt)}
                      </time>
                    )}
                    {message.schedule ? (
                      <div
                        className="team-group-schedule-row"
                        data-group-message-id={message.id}
                        tabIndex={-1}
                      >
                        <TeamAutomationReceipt
                          automationId={message.schedule.automationId}
                          onOpenAutomation={onOpenAutomation}
                        >
                          <CalendarClock size={14} aria-hidden="true" />
                          {t('chat.team.groupChat.scheduledMessage', {
                            title: message.schedule.title,
                          })}
                        </TeamAutomationReceipt>
                        {quoteButton(message.id)}
                      </div>
                    ) : (
                      <div className="team-group-user-row" data-group-message-id={message.id}>
                        {quoteButton(message.id)}
                        <div className="team-bubble team-bubble-self">
                          {quote && renderQuote(quote)}
                          <div>{message.text}</div>
                        </div>
                      </div>
                    )}
                  </Fragment>
                );
              }
              const { reply } = entry;
              const person = people.find((member) => member.id === reply.characterId);
              const profile = {
                id: reply.characterId,
                name: reply.authorName,
                avatar: person?.avatar ?? null,
                cover: null,
              };
              const status = replyStatus(reply);
              const preparing = reply.status === 'running' && !reply.text?.trim();
              return (
                <div className="team-group-reply-row" key={reply.id}>
                  <TeamAvatar people={[profile]} />
                  <div className="team-group-reply-column">
                    <span className="team-group-speaker" style={speakerColor(reply.characterId)}>
                      {reply.authorName}
                    </span>
                    <div className="team-group-bubble-actions">
                      <div className="team-bubble">
                        {preparing ? (
                          <div className="team-group-reply-preparing">
                            <span className="sr-only">{t('chat.team.replying')}</span>
                            <TeamReplyDots />
                          </div>
                        ) : (
                          reply.text && <div>{reply.text}</div>
                        )}
                        {status && <span className="team-group-reply-state">{t(status)}</span>}
                        {reply.attempt > 1 && reply.publishedAt !== null && (
                          <time
                            className="team-group-reply-state"
                            dateTime={new Date(reply.publishedAt).toISOString()}
                          >
                            {t('chat.team.groupChat.retried', {
                              time: dateTime.format(reply.publishedAt),
                            })}
                          </time>
                        )}
                        {status === 'chat.team.groupChat.modelUnavailable' && (
                          <button
                            className="team-group-text-button"
                            type="button"
                            onClick={onOpenModels}
                          >
                            {t('chat.team.groupChat.modelSettings')}
                          </button>
                        )}
                        {reply.retryable && (
                          <button
                            className="team-group-text-button"
                            type="button"
                            disabled={!!batch || chat.pending || chat.failed}
                            onClick={() =>
                              chat.act({
                                op: 'retry',
                                roomId: department.id,
                                replyId: reply.id,
                                attempt: reply.attempt,
                              })
                            }
                          >
                            {t('chat.team.retry')}
                          </button>
                        )}
                      </div>
                      {quoteButton(reply.id)}
                    </div>
                    {active &&
                      !chat.failed &&
                      reply.status === 'running' &&
                      batch?.status === 'running' &&
                      reply.pendingApprovals?.map((approval) => (
                        <ConnectionApprovalCard
                          key={approval.approvalId}
                          services={services}
                          {...approval}
                        />
                      ))}
                    {reply.tools?.length ? (
                      <span className="team-group-reply-state" data-testid="team-group-reply-tools">
                        {formatReplyTools(reply.tools, reply.toolCalls, t)}
                      </span>
                    ) : null}
                    {reply.scheduleReceipts?.map((receipt) => (
                      <TeamAutomationReceipt
                        key={receipt.automationId}
                        automationId={receipt.automationId}
                        onOpenAutomation={onOpenAutomation}
                      >
                        {t('chat.team.groupChat.viewSchedule', { title: receipt.title })}
                      </TeamAutomationReceipt>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {(batch || errorKey || verify || (chat.room && chat.failed)) && (
        <div className="team-group-controls">
          {batch?.status === 'routing' && (
            <span role="status">{t('chat.team.groupChat.routing')}</span>
          )}
          {(batch?.status === 'running' || batch?.status === 'routing') && target && (
            <button
              type="button"
              disabled={chat.pending || chat.failed}
              onClick={() => chat.act({ op: 'stop', ...target })}
            >
              <Square size={12} aria-hidden="true" />
              {t('chat.team.groupChat.stop')}
            </button>
          )}
          {batch?.status === 'paused' && target && (
            <>
              <button
                type="button"
                disabled={chat.pending || chat.failed}
                onClick={() => chat.act({ op: 'continue', ...target })}
              >
                {t('chat.team.groupChat.continue')}
              </button>
              <button
                type="button"
                disabled={chat.pending || chat.failed}
                onClick={() => chat.act({ op: 'cancelRemaining', ...target })}
              >
                {t('chat.team.groupChat.cancelRemaining')}
              </button>
            </>
          )}
          {batch?.status === 'stopping' && (
            <span role="status">{t('chat.team.groupChat.stopping')}</span>
          )}
          {batch?.status === 'unconfirmed' && (
            <span role="status">{t('chat.team.groupChat.unconfirmed')}</span>
          )}
          {chat.failed && (
            <button type="button" disabled={chat.pending} onClick={chat.refresh}>
              {t('chat.team.retry')}
            </button>
          )}
          {errorKey ? (
            <span role="alert">{t(errorKey)}</span>
          ) : (
            verify && <span role="status">{t('chat.team.groupChat.sendUnconfirmed')}</span>
          )}
          {verify && (
            <>
              <button type="button" disabled={chat.pending} onClick={chat.verifySend}>
                {t('chat.team.groupChat.verifySend')}
              </button>
              <button
                type="button"
                disabled={chat.pending}
                onClick={() => {
                  if (chat.abandonSend()) setFocus((previous) => previous + 1);
                }}
              >
                {t('chat.team.groupChat.abandonSend')}
              </button>
            </>
          )}
        </div>
      )}
      <TeamGroupComposer
        name={department.name}
        members={members}
        eligibleMemberIds={eligibleIds}
        defaults={chat.room ?? department}
        draft={chat.draft}
        disabled={composerDisabled}
        guidanceMode={guidanceMode}
        promptFocus={focus}
        onDraft={chat.setDraft}
        onSend={(audience) =>
          chat.send(
            audience,
            batch
              ? { guidanceTarget: { batchId: batch.id, generation: batch.generation } }
              : undefined,
          )
        }
      />
    </>
  );
}
