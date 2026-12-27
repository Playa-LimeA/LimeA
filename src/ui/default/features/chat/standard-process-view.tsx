import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ChevronRight, CircleAlert } from 'lucide-react';
import { Collapsible } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type { ChatMessage, ChatMessagePart } from '../../../../shared/contracts/chat';
import type { DeliveredSteer } from '../../../../shared/contracts/session-inputs';
import { setReasoningPreference } from './message-events';
import { InterruptedRequestNotice, type RequestDetailsIdentity } from './model-request-feedback';
import { nativeSearchKey, readNativeSearchPart } from './native-search-parts';
import { ProcessActivityIndicator } from './process-activity-indicator';
import { ProcessStatusLine, UnifiedProcessActivity } from './process-overview';
import { ProcessPlanCard } from './process-plan-card';
import { getProcessActivity, isPinnedTool, latestTodo } from './process-summary';
import {
  getStandardAnswerParts,
  groupStandardProcess,
  type StandardProcessNode,
} from './standard-process';
import { CommandNavigationContext } from './tools/command-view-context';

type ActivityGroup = Extract<StandardProcessNode, { kind: 'activity' }>;
type RenderPart = (part: ChatMessagePart) => ReactNode;

const detailClass = 'chat-process-content chat-process-timeline';

function isPlanResult(part: ChatMessagePart): boolean {
  return part.tool?.name === 'Todo' && part.tool.status === 'succeeded';
}

function groupProgress(parts: readonly ChatMessagePart[]) {
  const tools = new Set(parts.flatMap((part) => (part.tool ? [part.tool.status] : [])));
  const searches = new Set<string>();
  let completedSearch = false;
  let endedAt = parts[0]!.startedAt;
  for (const part of parts) {
    if (part.kind === 'tool') {
      endedAt = Math.max(endedAt, part.tool?.finishedAt ?? part.endedAt ?? part.startedAt);
    }
    const search = readNativeSearchPart(part);
    if (search?.observation.type !== 'activity') continue;
    const key = nativeSearchKey(search);
    if (search.observation.state === 'started') searches.add(key);
    else {
      searches.delete(key);
      completedSearch = true;
      endedAt = Math.max(endedAt, part.endedAt ?? part.startedAt);
    }
  }
  const pending =
    searches.size > 0 ||
    tools.has('input-streaming') ||
    tools.has('queued') ||
    tools.has('running') ||
    parts.some((part) => part.kind === 'tool' && !part.tool && part.state === 'streaming');
  const outcome: 'succeeded' | 'unknown' | 'failed' | 'cancelled' =
    tools.has('succeeded') || completedSearch
      ? 'succeeded'
      : tools.has('unknown')
        ? 'unknown'
        : tools.has('failed')
          ? 'failed'
          : tools.has('cancelled')
            ? 'cancelled'
            : 'succeeded';
  return { pending, outcome, endedAt };
}

function ProcessGroup({
  message,
  group,
  working,
  elapsedAt,
  roundWaitingForQuiz,
  roundWaitingForCommand,
  preferences,
  renderPart,
}: {
  message: ChatMessage;
  group: ActivityGroup;
  working: boolean;
  elapsedAt: number;
  roundWaitingForQuiz: boolean;
  roundWaitingForCommand: boolean;
  preferences: Map<string, boolean>;
  renderPart: RenderPart;
}) {
  const { t } = useTranslation('shell');
  const navigation = useContext(CommandNavigationContext);
  const key = 'process-group:' + group.key;
  const [open, setOpen] = useState(() => preferences.get(key) ?? false);
  const navigating = Boolean(
    navigation && group.parts.some((part) => part.partId === navigation.partId),
  );
  const expanded = open || navigating;
  useEffect(() => {
    if (!navigating) return;
    setReasoningPreference(preferences, key, true);
    setOpen(true);
  }, [key, navigating, preferences]);
  const { pending, outcome, endedAt } = groupProgress(group.parts);
  const active =
    working && (pending || !group.closed || roundWaitingForQuiz || roundWaitingForCommand);
  const elapsedSeconds = Math.max(
    1,
    Math.floor(((active ? elapsedAt : endedAt) - group.parts[0]!.startedAt) / 1_000),
  );
  const label = pending
    ? t('chat.process.interruptedStatus')
    : outcome === 'succeeded'
      ? undefined
      : t(`chat.tools.status_${outcome}`);
  const status = active ? (
    <UnifiedProcessActivity
      message={{ ...message, parts: group.parts }}
      waitingForQuizContinue={roundWaitingForQuiz}
      waitingForCommand={roundWaitingForCommand}
      elapsedSeconds={elapsedSeconds}
    />
  ) : (
    <ProcessStatusLine
      indicator={label && <CircleAlert className="chat-activity-icon" aria-hidden="true" />}
      label={label}
      animated={false}
      completed
      parts={group.parts}
      elapsedSeconds={elapsedSeconds}
    />
  );
  const details = group.parts
    .filter((part) => !isPlanResult(part))
    .map(renderPart)
    .filter(Boolean);
  const pinned = group.parts
    .filter((part) => part.tool && isPinnedTool(part.tool, message.status))
    .map(renderPart)
    .filter(Boolean);
  const attributes = {
    className: 'chat-process',
    'data-density': 'standard',
    'data-standard-group': group.key,
  };
  const activityClass = 'chat-activity chat-activity-live';

  // 无可展开详情的成功待办和生图结果由各自的卡片呈现。
  if (!active && !label && !details.length) return null;

  return details.length ? (
    <Collapsible.Root
      {...attributes}
      open={expanded}
      onOpenChange={(next) => {
        setReasoningPreference(preferences, key, next);
        setOpen(next);
      }}
    >
      <Collapsible.Trigger className={'chat-process-trigger ' + activityClass} type="button">
        {status}
        <ChevronRight aria-hidden="true" className="chat-process-chevron" />
      </Collapsible.Trigger>
      {!expanded && pinned.length > 0 && <div className="chat-process-pinned">{pinned}</div>}
      <Collapsible.Content>
        <div className={detailClass}>{details}</div>
      </Collapsible.Content>
    </Collapsible.Root>
  ) : (
    <div {...attributes}>
      <div className={'chat-process-summary ' + activityClass}>{status}</div>
    </div>
  );
}

export function StandardProcessView({
  message,
  avatar,
  working,
  elapsedAt,
  elapsedSeconds,
  interrupted,
  waitingForQuizContinue,
  waitingForCommand,
  open,
  onOpenChange,
  onOpenRequestDetails,
  preferences,
  renderPart,
  renderSteer,
}: {
  message: ChatMessage;
  avatar: ReactNode;
  working: boolean;
  elapsedAt: number;
  elapsedSeconds: number;
  interrupted: boolean;
  waitingForQuizContinue: boolean;
  waitingForCommand: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenRequestDetails: (identity: RequestDetailsIdentity) => void;
  preferences: Map<string, boolean>;
  renderPart: RenderPart;
  renderSteer: (steer: DeliveredSteer) => ReactNode;
}) {
  const { t } = useTranslation('shell');
  const complete = message.status === 'complete';
  const activity = useMemo(
    () =>
      working && getProcessActivity(message, { waitingForQuizContinue, waitingForCommand }).kind,
    [message, waitingForCommand, waitingForQuizContinue, working],
  );
  const waiting =
    activity === 'awaitingApproval' ||
    activity === 'awaitingAnswer' ||
    activity === 'awaitingQuizContinue' ||
    activity === 'waitingForCommand' ||
    activity === 'retrying';
  const ended = message.status !== 'partial';
  const nodes = useMemo(
    () => groupStandardProcess(message.parts, message.steers ?? [], ended),
    [message.parts, message.steers, ended],
  );
  const answer = useMemo(() => new Set(getStandardAnswerParts(message)), [message]);
  const plan = latestTodo(message.parts);
  const trigger = useRef<HTMLButtonElement>(null);
  const focused = useRef<HTMLElement | null>(null);
  const activeGroup = nodes.findLast((node) => node.kind === 'activity');
  const outerRequest =
    interrupted && message.modelRequest?.runId === message.runId ? message.modelRequest : null;
  const isOutside = (node: StandardProcessNode) =>
    node.kind === 'part' && (interrupted ? node.part.kind === 'text' : answer.has(node.part));
  const folding = interrupted || complete;
  const process = folding ? nodes.filter((node) => !isOutside(node)) : [];
  const hasFold =
    interrupted || process.some((node) => node.kind !== 'part' || Boolean(renderPart(node.part)));
  const visible = hasFold ? nodes.filter(isOutside) : nodes;
  const pinned = interrupted
    ? message.parts
        .filter((part) => part.tool?.approvalPending || part.tool?.questionPending)
        .map(renderPart)
        .filter(Boolean)
    : [];
  const planCard = plan && (
    <ProcessPlanCard
      messageId={message.messageId}
      items={plan}
      running={working}
      preferences={preferences}
    />
  );

  useLayoutEffect(() => {
    // 正文渲染节点保持原位。若聚合折叠移除了焦点，则交还当前折叠按钮。
    if (focused.current && !focused.current.isConnected) {
      focused.current = null;
      if (hasFold) trigger.current?.focus({ preventScroll: true });
    }
  });

  const renderNode = (node: StandardProcessNode) => {
    if (node.kind === 'part') return renderPart(node.part);
    if (node.kind === 'steer') return renderSteer(node.steer);
    const isLatest = node === activeGroup;
    return (
      <ProcessGroup
        key={node.key}
        group={node}
        message={message}
        working={working}
        elapsedAt={elapsedAt}
        roundWaitingForQuiz={isLatest && waitingForQuizContinue}
        roundWaitingForCommand={isLatest && waitingForCommand}
        preferences={preferences}
        renderPart={renderPart}
      />
    );
  };
  const adjustments = message.steers?.length ?? 0;
  return (
    <div
      className="chat-standard-process"
      onFocusCapture={(event) => {
        focused.current = event.target;
      }}
      onBlurCapture={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        if (event.relatedTarget) {
          focused.current = null;
          return;
        }
        const target = event.target;
        // Chromium 卸载焦点节点时也会报告空目标，等卸载完成后区分普通失焦。
        queueMicrotask(() => {
          if (focused.current === target) focused.current = null;
        });
      }}
    >
      {hasFold ? (
        <Collapsible.Root
          className="chat-process"
          data-density="standard"
          data-interrupted={interrupted || undefined}
          data-message-id={message.messageId}
          open={open}
          onOpenChange={onOpenChange}
        >
          <Collapsible.Trigger
            className="chat-process-trigger chat-activity chat-activity-live"
            type="button"
            ref={trigger}
          >
            {avatar}
            <ProcessStatusLine
              indicator={null}
              label={interrupted ? t('chat.process.interruptedStatus') : undefined}
              adjustments={adjustments}
              animated={false}
              completed
              parts={message.parts}
              elapsedSeconds={elapsedSeconds}
            />
            <ChevronRight aria-hidden="true" className="chat-process-chevron" />
          </Collapsible.Trigger>
          {!open && pinned.length > 0 && <div className="chat-process-pinned">{pinned}</div>}
          <Collapsible.Content>
            {outerRequest && (
              <InterruptedRequestNotice
                sessionId={message.sessionId}
                state={outerRequest}
                onOpen={onOpenRequestDetails}
              />
            )}
            <div className={detailClass}>
              {planCard}
              {process.map(renderNode)}
            </div>
          </Collapsible.Content>
        </Collapsible.Root>
      ) : (
        <div
          className="chat-process-summary chat-standard-avatar"
          data-answer-only={(complete && answer.size > 0) || undefined}
        >
          {avatar}
          {working && (
            <span className="chat-standard-work-status" role="status">
              <ProcessActivityIndicator active={!waiting} animation="ring" />
              {waiting ? t(`chat.process.activity.${activity}`) : t('chat.process.workingStatus')}
            </span>
          )}
        </div>
      )}
      {!hasFold && planCard}
      {visible.map(renderNode)}
    </div>
  );
}
