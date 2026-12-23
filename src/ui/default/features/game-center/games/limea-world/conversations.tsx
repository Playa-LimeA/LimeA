import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  ClipboardCheck,
  LockKeyhole,
  MessagesSquare,
  Reply,
  UsersRound,
  X,
} from 'lucide-react';
import {
  approvalProblem,
  canPropose,
  staff,
  type ChatRoom,
  type Role,
  type World,
  type WorldActivity,
} from '../../../../../../shared/games/limea-world/world';
import { CharacterAvatar } from '../../../../components/character-avatar';
import type { Handoff } from '../../../../../../shared/games/limea-world/handoff';
import { TeamReplyDots, TeamReplyIndicator } from '../../../team/team-reply-indicator';
import { ChatMarkdown, ChatTable } from './chat-content';
import { plainChatText } from './chat-markup';
import type { AssetItem } from './internet/asset-library';
import { AssetImage } from './internet/asset-image';
import { AssetGallery, PostReceipt, withAsset } from './chat-posts';
import { MeetingRecap, MeetingWelcome, Suggestions, Workload } from './chat-suggestions';
import { chatTopics } from './chat-topics';
import { money, type Props, useWords } from './panels';
import { ProposalCard } from './proposals';
import { ChatReceipt, OrderPrompts } from './delegation';
import { colleague, HandoffCard, HandoffDraft, HandoffHistory, roomHandoffs } from './handoffs';
import { StaffingDesk, staffingView } from './staffing';
import './conversations.css';
import { picture } from './pack';

const assistant = picture('icons/whale.svg');
const product = picture('icons/qwen.svg');
const studio = picture('icons/gpt.svg');
const growth = picture('icons/claude.svg');
const meeting = picture('icons/staff.svg');
const schedule = picture('icons/studio.svg');
const imageIcon = picture('icons/asset-library.svg');
const sendIcon = picture('icons/send.svg');

const limit = 360;
const contacts: ChatRoom[] = ['meeting', ...staff];
const icons = { assistant, product, studio, growth, meeting };
const focusLabels = {
  assistant: 'chatAssistantFocus',
  product: 'chatProductFocus',
  studio: 'chatStudioFocus',
  growth: 'chatGrowthFocus',
} as const;
export const activityLabels = {
  search: 'chatSearchResults',
  read: 'chatPageReview',
  table: 'chatTableSummary',
  assets: 'chatAssetReview',
  correct: 'chatCorrecting',
  colleagues: 'chatColleagues',
  workload: 'chatWorkload',
} as const;

function Avatar({ room, photo }: { room: ChatRoom; photo: string | null }) {
  return (
    <CharacterAvatar
      src={photo}
      className={'lw-im-face lw-im-' + room}
      fallback={<img className="lw-im-sticker" src={icons[room]} alt="" draggable={false} />}
    />
  );
}

// 只对本次打开团队页后、切去其他会话时才完成的回复标记未读。
function receipt(messages: World['messages'], room: ChatRoom) {
  const thread = messages.filter((m) => m.room === room);
  const last = thread.at(-1);
  return { count: thread.length, day: last?.day, text: last?.text };
}

function quoteExcerpt(text: string) {
  const line = plainChatText(text).replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length > 86 ? chars.slice(0, 85).join('') + '…' : line;
}

function ReplyWaiting({
  meeting,
  runId,
  activity,
}: {
  meeting: boolean;
  runId: string;
  activity: WorldActivity | undefined;
}) {
  const t = useWords();
  if (!meeting && !activity) return <TeamReplyIndicator key={runId} runId={runId} />;
  return (
    <span className="lw-im-typing">
      <TeamReplyDots />
      {activity ? t(activityLabels[activity]) : <span className="sr-only">{t('chatTyping')}</span>}
    </span>
  );
}

type ChatProps = Props & {
  initialWorker?: string | undefined;
  assets: AssetItem[];
  pictures: ReadonlyMap<string, string>;
  incoming: string | undefined;
  received: () => void;
  pickAsset: () => void;
  selected: number | null;
  onSelect: (id: number) => void;
  openPost: (index: number) => void;
};

export function Chat({
  client,
  w,
  initialWorker,
  selected,
  onSelect,
  openPost,
  assets,
  pictures,
  incoming,
  received,
  pickAsset,
}: ChatProps) {
  const t = useWords();
  const [room, setRoom] = useState<ChatRoom>(w.task?.room ?? (incoming ? 'growth' : 'meeting'));
  const target = w.staffing && !w.task?.room && !incoming ? initialWorker : undefined;
  const [showStaffing, setShowStaffing] = useState(!!target);
  const pendingWorker = useRef(target);
  const conversation = useRef<HTMLDivElement>(null);
  const scheduling = showStaffing && !!w.staffing && !incoming;
  const roster = scheduling ? staffingView(w) : undefined;
  const [drafts, setDrafts] = useState<Partial<Record<ChatRoom, string>>>({});
  const [attachments, setAttachments] = useState<Partial<Record<ChatRoom, string>>>({});
  const [replies, setReplies] = useState<Partial<Record<ChatRoom, number | undefined>>>({});
  const replyId = replies[room];
  const reply = w.handoffs?.find(
    (item) => item.id === replyId && item.from === room && item.status === 'waiting',
  );
  const attachmentId = attachments[room];
  const attachment =
    attachmentId && assets.find((item) => item.id === attachmentId && item.source === 'mine');
  const [seen, setSeen] = useState(
    () => new Map(contacts.map((id) => [id, receipt(w.messages, id)])),
  );
  const [showTopics, setShowTopics] = useState(false);
  const [showOrders, setShowOrders] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const draft = drafts[room] ?? '';
  const composer = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const timeline = useRef<HTMLDivElement>(null);
  const opened = useRef<HTMLButtonElement | null>(null);
  const follow = useRef(true);
  const member = (id: Role | 'meeting' | 'owner') => w.people.find((p) => p.role === id);
  const name = (id: Role | 'meeting' | 'owner') => member(id)?.name || t(id);
  const followupName = (id: Role) => {
    const label = name(id);
    return staff.some((other) => other !== id && name(other) === label) ? t(id) : label;
  };
  const avatar = (id: Role | 'meeting') => {
    const contact = id === 'meeting' ? id : staff.find((item) => item === id);
    if (!contact) return null;
    const characterId = member(id)?.characterId;
    const card = characterId ? client.cards.find((c) => c.characterId === characterId) : undefined;
    return <Avatar room={contact} photo={card?.avatar || card?.portrait || null} />;
  };
  const meeting = room === 'meeting';
  const coworker = colleague(w, room);
  const participants = t('chatMembers', { n: staff.length });
  const messages = w.messages.concat(w.task?.pendingMessages ?? []);
  const thread = messages.filter((m) => m.room === room);
  // 授权、撤销和发布都会追加回执。同一委托只在最后一条回执提供操作。
  const latestOrders = new Map<number, World['messages'][number]>();
  const latestDrafts = new Map<number, World['messages'][number]>();
  for (const message of thread) {
    if (message.ticketId !== undefined) latestOrders.set(message.ticketId, message);
    if (message.draftId !== undefined) latestDrafts.set(message.draftId, message);
  }
  const proposal = (id?: number) =>
    id === undefined ? undefined : w.projects.find((p) => p.id === id);
  const latest = proposal(thread.findLast((m) => m.proposalId !== undefined)?.proposalId);
  const pending = w.task?.room === room ? w.task : null;
  const { running, linked, history, waiting } = roomHandoffs(w, room, thread);
  // 临时行只出现在当前会话里。正式发言到达后复用这一行的头像和气泡。
  const live =
    pending && !running && !pending.failed && w.status === 'active'
      ? {
          day: w.day,
          role: pending.role,
          room,
          text: pending.preview?.text ?? '',
          ...(pending.followupFrom ? { followupFrom: pending.followupFrom } : {}),
        }
      : null;
  if (live) thread.push(live);
  const empty = thread.length === 0 && !running && !history.length && !waiting.length;
  const suggesting = empty || showTopics;
  const topics = chatTopics(w, room, t);
  const inputLabel = meeting
    ? t(suggesting ? 'chatDiscuss' : 'chatFollow')
    : t('chatMessageTo', { name: name(room) });
  let placeholder = inputLabel;
  if (reply) placeholder = t('handoffPlaceholder', { id: reply.id });
  else if (attachment) placeholder = t('chatAttachmentHint');
  else if (latest?.status === 'idea') {
    placeholder = approvalProblem(w, latest)
      ? t('chatReviseHint')
      : t('chatApproveHint', { cost: money(latest.cost) });
  } else if (room === 'growth') placeholder = t('chatPostHint');
  else if (canPropose(w.projects, w.day))
    placeholder = meeting
      ? t('chatProposalDiscuss')
      : t('chatProposalMessage', { name: name(room) });
  const canCompose = !client.busy && !w.task && !w.closed && draft.length <= limit;
  const canSend =
    canCompose &&
    !!draft.trim() &&
    (replyId !== undefined ? !!reply && !attachmentId : !attachmentId || !!attachment);
  const status =
    w.task?.room &&
    t(w.task.failed ? 'chatInterrupted' : 'chatPending', { name: name(w.task.role) });

  function preview(id: ChatRoom) {
    if (w.task?.room === id) return status;
    const unsent = !w.closed && (room !== id || scheduling) && drafts[id]?.trim();
    if (unsent)
      return (
        <>
          <span className="lw-im-draft">{t('chatDraft')}</span> {plainChatText(unsent)}
        </>
      );
    const question = !w.closed && w.handoffs?.find((h) => h.from === id && h.status === 'waiting');
    if (question) return t('handoffQuestion', { id: question.id });
    const last = messages.findLast((m) => m.room === id);
    if (last)
      return id === 'meeting'
        ? t('chatPreview', { name: name(last.role), text: plainChatText(last.text) })
        : plainChatText(last.text);
    if (id === 'meeting') return participants;
    return member(id)?.name ? t(id) : t(focusLabels[id]);
  }

  function unread(id: ChatRoom) {
    const prev = seen.get(id);
    const last = receipt(w.messages, id);
    return (
      (id !== room || scheduling) &&
      prev &&
      last.count > 0 &&
      (last.count > prev.count || last.day !== prev.day || last.text !== prev.text)
    );
  }

  function switchRoom(id: ChatRoom) {
    setShowStaffing(false);
    if (room === id) return;
    if (!scheduling) setSeen((prev) => new Map(prev).set(room, receipt(w.messages, room)));
    follow.current = true;
    composing.current = false;
    setShowTopics(false);
    setShowOrders(false);
    setTooLong(false);
    setRoom(id);
  }

  // 从虚拟电脑返回时，只替换当前会话的配图。未发送的附件不进入存档。
  useLayoutEffect(() => {
    if (!incoming) return;
    setShowStaffing(false);
    setAttachments((prev) => ({ ...prev, [room]: incoming }));
    setDrafts((prev) => ({ ...prev, [room]: withAsset(prev[room] ?? '', null, t) }));
    received();
    composer.current?.focus();
  }, [incoming, room, received, t]);

  function removeAttachment() {
    setAttachments((prev) => {
      if (prev[room] !== attachmentId) return prev;
      const next = { ...prev };
      delete next[room];
      return next;
    });
  }

  useLayoutEffect(() => {
    if (selected === null && !scheduling && follow.current && timeline.current)
      timeline.current.scrollTop = empty ? 0 : timeline.current.scrollHeight;
  }, [
    room,
    w.sequence,
    empty,
    showTopics,
    showOrders,
    live?.text,
    pending?.activity,
    selected,
    scheduling,
  ]);

  function openProposal(id: number, trigger: HTMLButtonElement) {
    // 同一份提案可以有多条回执，返回时应聚焦刚刚点开的那一条。
    opened.current = trigger;
    onSelect(id);
  }

  useLayoutEffect(() => {
    if (selected !== null) return;
    // 从办公室提醒进入时只定位一次，后续操作或切换会话不抢滚动位置。
    if (pendingWorker.current) {
      const id = CSS.escape(pendingWorker.current);
      conversation.current
        ?.querySelector(`[data-worker="${id}"], [data-left="${id}"]`)
        ?.scrollIntoView({ block: 'center' });
      pendingWorker.current = undefined;
    }
    opened.current?.focus();
    opened.current = null;
  }, [selected]);

  function updateDraft(value: string) {
    setTooLong(value.length > limit);
    if (value.length > limit) return false;
    setDrafts((prev) => ({ ...prev, [room]: value }));
    return true;
  }

  function pick(text: string) {
    const keep = draft.trim() && !topics.some((topic) => topic.text === draft);
    const accepted = updateDraft(keep ? draft + '\n' + text : text);
    if (accepted && meeting) setShowTopics(false);
    composer.current?.focus();
  }

  function orderPrompt(text: string) {
    if (composing.current || !canCompose || draft.trim() || attachmentId || reply) return;
    setShowOrders(false);
    pick(text);
  }

  function selectReply(id?: number) {
    setReplies((prev) => ({ ...prev, [room]: id }));
    setShowOrders(false);
    composer.current?.focus();
  }

  function handoff(item: Handoff | undefined, standalone = false) {
    if (!item) return null;
    return (
      <HandoffCard
        key={item.id}
        item={item}
        w={w}
        standalone={standalone}
        reply={selectReply}
        disabled={!canCompose || !!attachmentId || replyId === item.id}
      />
    );
  }

  function quote(message: World['messages'][number]) {
    const project = proposal(message.proposalId);
    const text = project
      ? t('chatProposalQuote', { id: project.id, title: project.title })
      : quoteExcerpt(message.text);
    const header = ('> ' + name(message.role) + ' · ' + text).replace(/[\r\n]+/g, ' ');
    updateDraft(header + '\n\n' + draft);
    composer.current?.focus();
  }

  function submit() {
    if (!canSend || composing.current) return;
    follow.current = true;
    setShowTopics(false);
    setShowOrders(false);
    setTooLong(false);
    composer.current?.focus();
    void client
      .act({
        kind: 'ask',
        role: room,
        text: draft.trim(),
        ...(attachment ? { attachmentId: attachment.id } : {}),
        ...(reply ? { handoffId: reply.id } : {}),
      })
      .then((ok) => {
        if (!ok) return;
        setDrafts((prev) => (prev[room] === draft ? { ...prev, [room]: '' } : prev));
        if (attachment) removeAttachment();
        if (reply)
          setReplies((prev) => (prev[room] === reply.id ? { ...prev, [room]: undefined } : prev));
      });
  }

  return (
    <div ref={conversation} className="lw-conversation" hidden={selected !== null}>
      <nav className="lw-im-contacts" aria-label={t('chatRooms')}>
        {contacts.map((id) => (
          <Fragment key={id}>
            {id === 'assistant' && <small className="lw-im-label">{t('chatPrivate')}</small>}
            <button
              data-room={id}
              aria-pressed={!roster && room === id}
              onClick={() => switchRoom(id)}
            >
              {avatar(id)}
              <span>
                <b>{name(id)}</b>
                <small>{preview(id)}</small>
              </span>
              {unread(id) && <i className="lw-im-unread" role="img" aria-label={t('chatUnread')} />}
            </button>
            {id === 'meeting' && w.staffing && (
              <button
                data-action="staffing"
                aria-pressed={!!roster}
                onClick={() => {
                  if (scheduling) return;
                  setSeen((prev) => new Map(prev).set(room, receipt(w.messages, room)));
                  setShowStaffing(true);
                }}
              >
                <span className="lw-im-face">
                  <img className="lw-im-sticker" src={schedule} alt="" />
                </span>
                <span>
                  <b>{t('staffNav')}</b>
                  <small>
                    {t('staffHeadcount', {
                      n: w.staffing.hires.filter((h) => !w.staffing?.care?.[h.id]?.leftDay).length,
                    })}
                  </small>
                </span>
              </button>
            )}
          </Fragment>
        ))}
      </nav>
      {roster && (
        <StaffingDesk
          roster={roster}
          act={client.act}
          disabled={client.busy || !!w.task || w.closed || w.status !== 'active'}
        />
      )}
      <section className="lw-im-thread" aria-label={name(room)} hidden={!!roster}>
        <header>
          <b title={name(room)}>{name(room)}</b>
          <small>{meeting ? participants : member(room)?.name ? t(room) : t('chatPrivate')}</small>
          <small className="lw-im-date">
            <CalendarDays size={15} aria-hidden />
            {t('day', { n: w.day })}
          </small>
        </header>
        <div
          ref={timeline}
          role="log"
          aria-label={name(room)}
          className="lw-im-log"
          onScroll={(event) => {
            const el = event.currentTarget;
            follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 44;
          }}
        >
          <HandoffHistory key={room} items={history} w={w} onSelect={openProposal} />
          {thread.map((m, index) => (
            <Fragment key={room + '-' + index}>
              {thread[index - 1]?.day !== m.day && (
                <small className="lw-im-day">{t('day', { n: m.day })}</small>
              )}
              <div
                data-message={m.role}
                data-streaming={m === live || undefined}
                className="lw-im-message"
              >
                {m.role !== 'owner' && avatar(m.role)}
                <div>
                  {m.role !== 'owner' && (
                    <div className="lw-im-author">
                      <b>{name(m.role)}</b>
                      {member(m.role)?.name && <small>{t(m.role)}</small>}
                      {meeting && m.followupFrom && (
                        <small className="lw-im-followup" title={t(m.followupFrom)}>
                          {t('chatRespondingTo', { name: followupName(m.followupFrom) })}
                        </small>
                      )}
                    </div>
                  )}
                  <div className="lw-im-bubble">
                    {m === live && !m.text ? (
                      <ReplyWaiting
                        meeting={meeting}
                        runId={w.id + '-' + w.sequence}
                        activity={pending?.activity}
                      />
                    ) : (
                      <ChatMarkdown text={m.text} />
                    )}
                  </div>
                  {m.table && <ChatTable table={m.table} />}
                  {handoff(linked.get(m))}
                  {((m.ticketId !== undefined && latestOrders.get(m.ticketId) === m) ||
                    (m.draftId !== undefined && latestDrafts.get(m.draftId) === m)) && (
                    <ChatReceipt
                      client={client}
                      w={w}
                      message={m}
                      pick={draft.trim() || attachmentId || reply ? undefined : orderPrompt}
                    />
                  )}
                  {m.assets && (
                    <AssetGallery
                      assets={m.assets}
                      disabled={!canCompose || !!reply}
                      select={(id) => {
                        if (composing.current) return;
                        if (updateDraft(withAsset(draft, id, t))) removeAttachment();
                        composer.current?.focus();
                      }}
                    />
                  )}
                  {m.postIndex !== undefined && (
                    <PostReceipt
                      pictures={pictures}
                      post={w.posts[m.postIndex]}
                      index={m.postIndex}
                      open={openPost}
                    />
                  )}
                  {m.proposalId !== undefined && (
                    <ProposalCard
                      p={proposal(m.proposalId)}
                      closed={w.closed}
                      revision={m.proposalRevision}
                      approval={m.proposalApproval}
                      rejection={m.proposalRejection}
                      onSelect={openProposal}
                    />
                  )}
                </div>
                {!w.closed && m !== live && (
                  <button
                    data-action="quote"
                    aria-label={t('chatQuote')}
                    title={t('chatQuote')}
                    onClick={() => quote(m)}
                  >
                    <Reply size={15} aria-hidden />
                  </button>
                )}
              </div>
            </Fragment>
          ))}
          {waiting.map((item) => handoff(item, true))}
          {handoff(running, true)}
          {pending?.failed && <small className="lw-im-status">{status}</small>}
          {meeting && !empty && !pending && <MeetingRecap w={w} name={name} />}
          {!pending && !reply && (empty || (!w.closed && (!meeting || showTopics))) && (
            <div className={empty ? 'lw-im-empty' : 'lw-im-suggestions'}>
              {empty &&
                (meeting && !w.closed ? (
                  <MeetingWelcome w={w} />
                ) : (
                  <>
                    {avatar(room)}
                    <b>{name(room)}</b>
                    {w.closed ? <small>{t('chatEmpty')}</small> : <Workload w={w} />}
                  </>
                ))}
              {!!topics.length && <Suggestions meeting={meeting} topics={topics} pick={pick} />}
            </div>
          )}
        </div>
        {!w.closed && (
          <div className="lw-im-compose">
            {showOrders && !meeting && w.delegation && !reply && (
              <OrderPrompts
                w={w}
                room={room}
                pick={orderPrompt}
                disabled={!canCompose || !!draft.trim() || !!attachmentId}
              />
            )}
            {replyId !== undefined && (
              <HandoffDraft
                id={replyId}
                item={reply}
                hasImage={!!attachmentId}
                cancel={() => selectReply()}
              />
            )}
            {attachmentId && (
              <div data-chat-attachment="">
                {attachment && <AssetImage key={attachment.id} item={attachment} />}
                <span>{attachment ? attachment.name : t('chatMissingAsset')}</span>
                <button
                  data-chat-remove-asset=""
                  aria-label={t('chatRemoveAsset')}
                  onClick={removeAttachment}
                >
                  <X size={15} aria-hidden />
                </button>
              </div>
            )}
            <textarea
              key={room}
              ref={composer}
              rows={1}
              aria-label={inputLabel}
              placeholder={placeholder}
              maxLength={limit}
              value={draft}
              onChange={(event) => updateDraft(event.target.value)}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDown={(event) => {
                if (
                  event.key !== 'Enter' ||
                  event.shiftKey ||
                  composing.current ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229
                )
                  return;
                event.preventDefault();
                if (!event.repeat) submit();
              }}
            />
            <div className="lw-im-actions">
              {!meeting ? (
                <small>
                  {coworker ? (
                    <MessagesSquare size={14} aria-hidden />
                  ) : (
                    <LockKeyhole size={14} aria-hidden />
                  )}
                  {reply
                    ? t('handoffRecipient', { name: followupName(reply.to) })
                    : coworker
                      ? t('handoffScope')
                      : t('chatOnly', { name: name(room) })}
                </small>
              ) : empty || pending ? (
                <small>
                  <UsersRound size={15} aria-hidden />
                  {t('chatEveryone')}
                </small>
              ) : (
                <button
                  data-action="topics"
                  aria-expanded={showTopics}
                  onClick={() => {
                    follow.current = true;
                    setShowTopics(!showTopics);
                  }}
                >
                  <MessagesSquare size={15} aria-hidden />
                  {t(showTopics ? 'chatCollapse' : 'chatTopics')}
                </button>
              )}
              {tooLong && <small role="alert">{t('chatTooLong')}</small>}
              {!meeting && w.delegation && !reply && (
                <button
                  data-order-prompts=""
                  aria-expanded={showOrders}
                  onClick={() => setShowOrders(!showOrders)}
                >
                  <ClipboardCheck size={16} aria-hidden />
                  {t('orderExamples')}
                </button>
              )}
              {draft.length >= 300 && (
                <small>
                  {draft.length}/{limit}
                </small>
              )}
              <button
                data-chat-pick-asset=""
                disabled={!canCompose || !!reply}
                onClick={pickAsset}
                title={t('chatPickAsset')}
                aria-label={t('chatPickAsset')}
              >
                <img src={imageIcon} width="21" alt="" />
                <span>{t('chatAssetButton')}</span>
              </button>
              <button data-action="send" disabled={!canSend} onClick={submit}>
                <img src={sendIcon} width="20" alt="" />
                {t(meeting ? (suggesting ? 'chatStart' : 'chatContinue') : 'send')}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
