import {
  memo,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Collapsible } from 'radix-ui';
import { ChevronRight, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ChatApi, ChatMessage, ChatMessagePart } from '../../../../shared/contracts/chat';
import type {
  FileReferenceActions,
  OpenFileReference,
} from '../../components/ai-elements/file-reference-context';
import type { StreamingBoundaryStore } from '../../components/ai-elements/streaming-timeline/boundary-store';
import { CharacterAvatar } from '../../components/character-avatar';
import {
  collectNativeSearchSources,
  NativeSearchPart,
  NativeSearchSources,
} from './search-sources';
import { readNativeSearchPart } from './native-search-parts';
import { ReasoningPart } from './reasoning-part';
import { ToolPart } from './tool-part';
import { findFinalAnswerIndex } from './message-events';
import { AssistantMarkdown } from './assistant-markdown';
import {
  LocalImageHostContext,
  LocalImageMessageContext,
} from '../../components/ai-elements/local-image';
import { createGeneratedImagePreviewLoader } from '../../components/ai-elements/generated-image-preview-loader';
import { imagePreviewUrl } from '../../components/image-preview-url';
import { CommandNavigationContext } from './tools/command-view-context';
import type { DeliveredSteer } from '../../../../shared/contracts/session-inputs';
import { useProcessDensity } from '../../theme/appearance-settings-context';
import { ChatNotice } from './chat-notice';
import { InterruptedRequestNotice, type RequestDetailsIdentity } from './model-request-feedback';
import { ProcessActivityIndicator } from './process-activity-indicator';
import {
  InterruptedProcessStatus,
  ProcessOverview,
  UnifiedProcessActivity,
} from './process-overview';
import { isPinnedTool, latestTodo } from './process-summary';
import { StandardProcessView } from './standard-process-view';
import './input-queue.css';
import './process-density.css';

const GeneratedImageGallery = lazy(() =>
  import('./generated-image-gallery').then((module) => ({ default: module.GeneratedImageGallery })),
);
const PROCESS_PREFERENCE_LIMIT = 256;

export interface ProcessPreference {
  open?: boolean;
  timelineOpen?: boolean;
}

interface AssistantMessageProps {
  onOpenFileReference?: OpenFileReference | undefined;
  avatarUrl: string | null;
  message: ChatMessage;
  isStreaming: boolean;
  activeMainRunId?: string | null | undefined;
  compactInterruption: boolean;
  onOpenRequestDetails: (identity: RequestDetailsIdentity) => void;
  waitingForQuizContinue: boolean;
  waitingForCommand: boolean;
  getToolResult: ChatApi['getToolResult'];
  reasoningPreferences: Map<string, boolean>;
  streamingBoundaryStore?: StreamingBoundaryStore | undefined;
  toolPreferences: Map<string, boolean>;
  processPreferences: Map<string, ProcessPreference>;
}

/** 只改变展示分组：后台持久顺序、消息正文及下一轮上下文保持由原契约负责。 */
export const AssistantMessage = memo(function AssistantMessage({
  onOpenFileReference,
  avatarUrl,
  message,
  isStreaming,
  activeMainRunId,
  compactInterruption,
  onOpenRequestDetails,
  waitingForQuizContinue,
  waitingForCommand,
  getToolResult,
  reasoningPreferences,
  streamingBoundaryStore,
  toolPreferences,
  processPreferences,
}: AssistantMessageProps) {
  const { t } = useTranslation('shell');
  const density = useProcessDensity();
  const standard = density === 'standard' && activeMainRunId !== undefined;
  const compactDensity = density === 'compact' || (density === 'standard' && !standard);
  const navigation = useContext(CommandNavigationContext);
  const imageHost = useContext(LocalImageHostContext);
  const generatedReferences = Boolean(imageHost?.generatedMessageReferences);
  const readGeneratedImage = imageHost?.generated;
  const { sessionId, messageId } = message;
  const loadGeneratedImage = useMemo(() => {
    if (!generatedReferences || !readGeneratedImage) return undefined;
    return createGeneratedImagePreviewLoader(async (executionId) => {
      const { data, mediaType } = await readGeneratedImage({
        sessionId,
        messageId,
        executionId,
        reference: 'message',
      });
      return imagePreviewUrl(data, mediaType);
    });
  }, [generatedReferences, readGeneratedImage, sessionId, messageId]);
  const [gallerySelection, setGallerySelection] = useState<{ id: string }>();
  const locateGeneratedImage = useCallback((id: string) => setGallerySelection({ id }), []);
  const openReference = useCallback<FileReferenceActions['onOpen']>(
    (reference, application) => onOpenFileReference?.(reference, sessionId, application),
    [onOpenFileReference, sessionId],
  );
  const [preference, setPreference] = useState(() => processPreferences.get(message.messageId));
  const savePreference = useCallback(
    (change: ProcessPreference) => {
      const next = { ...processPreferences.get(message.messageId), ...change };
      processPreferences.delete(message.messageId);
      processPreferences.set(message.messageId, next);
      while (processPreferences.size > PROCESS_PREFERENCE_LIMIT)
        processPreferences.delete(processPreferences.keys().next().value!);
      setPreference(next);
    },
    [message.messageId, processPreferences],
  );
  useEffect(() => {
    if (
      !navigation ||
      navigation.sessionId !== message.sessionId ||
      navigation.messageId !== message.messageId
    )
      return;
    savePreference({ open: true, timelineOpen: true });
  }, [navigation, message.sessionId, message.messageId, savePreference]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusWithinProcess = useRef(false);
  const sources = collectNativeSearchSources(message.parts);
  // 过程详情收进折叠区，最终答复和生图图库在折叠区外展示。
  const steers = message.steers ?? [];
  const hasProcessParts =
    steers.length > 0 ||
    message.parts.some(
      (part) => part.kind === 'tool' || part.kind === 'search' || part.kind === 'reasoning',
    );
  const answerIndex = findFinalAnswerIndex(message.parts, steers);
  const working = message.status === 'partial' && isStreaming;
  const primaryCompact = compactDensity && activeMainRunId !== undefined;
  const activityInHeader = compactDensity && working && activeMainRunId === message.runId;
  // 原生搜索事件可能晚于最终正文，精简模式仍将它们归入过程区。
  const compact =
    compactDensity &&
    (activityInHeader ||
      message.parts.some(
        (part) =>
          part.kind === 'tool' || readNativeSearchPart(part)?.observation.type === 'activity',
      ));
  const processParts =
    standard || !hasProcessParts
      ? []
      : answerIndex < 0
        ? message.parts
        : compact
          ? message.parts.filter((part, index) => index < answerIndex || part.kind === 'search')
          : message.parts.slice(0, answerIndex);
  const answerParts = !hasProcessParts
    ? message.parts
    : answerIndex < 0
      ? []
      : message.parts.slice(answerIndex);
  // 单步结束与重试不触发终态布局，手动开合优先于终态默认值。
  const complete = message.status === 'complete';
  const autoCollapse = compactInterruption || (complete && answerIndex >= 0);
  const plan = compact ? latestTodo(processParts) : null;
  const summaryInside = compact && complete;
  const overviewInside = summaryInside || compactInterruption;
  const open = preference?.open ?? (compact ? !working && !autoCollapse : !autoCollapse);
  const timelineOpen = preference?.timelineOpen ?? false;
  const setProcessOpen = (next: boolean) =>
    savePreference(summaryInside ? { open: next } : { open: next, timelineOpen: next });
  const startedAt =
    primaryCompact || standard
      ? message.createdAt
      : (processParts.reduce<number | null>(
          (earliest, part) =>
            earliest === null ? part.startedAt : Math.min(earliest, part.startedAt),
          null,
        ) ?? message.createdAt);
  const finishedAt = message.parts.reduce<number | null>(
    (latest, part) =>
      part.endedAt === null
        ? latest
        : latest === null
          ? part.endedAt
          : Math.max(latest, part.endedAt),
    null,
  );
  const [clock, setClock] = useState(() => ({ sampledAt: Date.now(), duringRun: working }));
  let elapsedAt = finishedAt ?? message.updatedAt;
  if (working) elapsedAt = clock.sampledAt;
  else if (primaryCompact || standard) {
    // 终态分块可能早于等待结束，实时回执至少保留已显示的运行耗时。
    elapsedAt = Math.max(elapsedAt, message.updatedAt, clock.duringRun ? clock.sampledAt : 0);
  }
  const elapsedSeconds = Math.max(1, Math.floor((elapsedAt - startedAt) / 1_000));

  useEffect(() => {
    if (!working) return;
    const interval = setInterval(() => setClock({ sampledAt: Date.now(), duringRun: true }), 1_000);
    return () => clearInterval(interval);
  }, [working]);

  useLayoutEffect(() => {
    // 自动收起移除详情时，把其中的键盘焦点交还摘要，避免丢到页面根节点。
    if (!open && focusWithinProcess.current) {
      triggerRef.current?.focus();
      focusWithinProcess.current = false;
    }
  }, [open]);

  const generated = message.parts.flatMap((part) =>
    part.kind === 'tool' && part.tool?.name === 'GenerateImage' ? [part.tool] : [],
  );
  const gallerySources = generated
    .filter((tool) => tool.status === 'succeeded' && tool.result?.type === 'generated-image')
    .map((tool) => 'generated:' + tool.executionId)
    .join(' ');
  const renderPart = (part: ChatMessagePart) => {
    if (part.tool?.name === 'GenerateImage') return null;
    if (readNativeSearchPart(part)?.observation.type === 'source') return null;
    return part.kind === 'search' ? (
      <NativeSearchPart key={part.partId} part={part} parts={message.parts} running={isStreaming} />
    ) : part.kind === 'tool' ? (
      <ToolPart
        key={part.partId}
        part={part}
        sessionId={message.sessionId}
        getToolResult={getToolResult}
        preferences={toolPreferences}
      />
    ) : part.kind === 'reasoning' ? (
      <ReasoningPart
        isRunning={isStreaming}
        key={part.partId}
        part={part}
        preferences={reasoningPreferences}
      />
    ) : part.text || part.state === 'truncated' ? (
      <div className="chat-assistant-content" data-part-id={part.partId} key={part.partId}>
        {part.text && (
          <Suspense
            fallback={
              <span aria-hidden="true" className="chat-markdown-loading">
                …
              </span>
            }
          >
            <LocalImageMessageContext.Provider
              value={{
                sessionId: message.sessionId,
                messageId: message.messageId,
                streaming: isStreaming,
                ...(generatedReferences ? { locateGeneratedImage } : {}),
                ...(loadGeneratedImage ? { loadGeneratedImage } : {}),
              }}
            >
              <AssistantMarkdown
                outputViews
                gallerySources={gallerySources}
                className="typeset"
                content={part.text}
                streaming={isStreaming && part.state === 'streaming'}
                streamingTimeline={
                  activeMainRunId !== undefined && isStreaming && part.state === 'streaming'
                    ? {
                        sessionId: message.sessionId,
                        runId: message.runId,
                        messageId: message.messageId,
                        partId: part.partId,
                        partOrdinal: part.ordinal,
                        attemptId: part.attemptId ?? '',
                      }
                    : undefined
                }
                streamingBoundaryStore={
                  activeMainRunId !== undefined && isStreaming && part.state === 'streaming'
                    ? streamingBoundaryStore
                    : undefined
                }
                fileReferences={onOpenFileReference ? { onOpen: openReference } : undefined}
              />
            </LocalImageMessageContext.Provider>
          </Suspense>
        )}
        {part.state === 'truncated' && (
          <div className="chat-part-truncated">{t('chat.outputTruncated')}</div>
        )}
      </div>
    ) : null;
  };

  // 引导按实际投递位置插在过程分块之间；位置在全部分块之后的排在过程区末尾。
  const renderSteer = (steer: DeliveredSteer) => (
    <div className="chat-steer" key={`steer-${steer.inputId}`} data-steer-state={steer.state}>
      <div className="chat-steer__bubble">
        <span className="chat-steer__label">{t('chat.queue.steerLabel')}</span>
        {steer.content}
      </div>
    </div>
  );
  const processNodes: ReturnType<typeof renderPart>[] = [];
  const pinnedNodes: ReturnType<typeof renderPart>[] = [];
  let nextSteer = 0;
  for (const part of processParts) {
    while (
      nextSteer < steers.length &&
      (steers[nextSteer]!.beforePartOrdinal ?? Infinity) <= part.ordinal
    )
      processNodes.push(renderSteer(steers[nextSteer++]!));
    if (compact && part.kind === 'text') continue;
    // 成功的计划由卡片展示。异常终态和仍在运行的调用保留原始工具行。
    if (compact && part.tool?.name === 'Todo' && part.tool.status === 'succeeded') continue;
    const node = renderPart(part);
    if (!node) continue;
    processNodes.push(node);
    if (
      (compact || compactInterruption) &&
      part.tool &&
      (compactInterruption
        ? part.tool.approvalPending || part.tool.questionPending
        : isPinnedTool(part.tool, message.status))
    )
      pinnedNodes.push(node);
  }
  while (nextSteer < steers.length) processNodes.push(renderSteer(steers[nextSteer++]!));

  // 头像挂在「已工作 x 秒」行左侧。
  const avatarSlot = <CharacterAvatar src={avatarUrl} className="chat-message-avatar" />;
  const processLabel =
    t(
      working
        ? 'chat.process.working'
        : message.status === 'complete'
          ? 'chat.process.worked'
          : 'chat.process.interrupted',
      { seconds: elapsedSeconds },
    ) + (steers.length ? t('chat.queue.adjustments', { count: steers.length }) : '');
  const header = (
    <>
      {avatarSlot}
      {activityInHeader ? (
        <UnifiedProcessActivity
          message={message}
          elapsedSeconds={elapsedSeconds}
          waitingForQuizContinue={waitingForQuizContinue}
          waitingForCommand={waitingForCommand}
        />
      ) : compactInterruption ? (
        <InterruptedProcessStatus parts={processParts} elapsedSeconds={elapsedSeconds} />
      ) : (
        <>
          {working && <LoaderCircle aria-hidden="true" className="chat-process-spinner" />}
          <span className="chat-process-label">{processLabel}</span>
        </>
      )}
    </>
  );
  const activityClass =
    activityInHeader || compactInterruption ? ' chat-activity chat-activity-live' : '';
  const hasTimeline = processNodes.length > 0;
  const summaryTogglesTimeline = summaryInside && hasTimeline;
  const interruptionRequest =
    compactInterruption && message.modelRequest?.runId === message.runId
      ? message.modelRequest
      : null;
  const canExpandProcess =
    hasTimeline || (overviewInside && plan !== null) || Boolean(interruptionRequest);
  const overview = compact && (hasTimeline || plan) && (
    <ProcessOverview
      messageId={message.messageId}
      processParts={processParts}
      plan={plan}
      working={working}
      complete={complete}
      open={summaryInside ? timelineOpen : open}
      onToggle={hasTimeline && !summaryInside ? () => setProcessOpen(!open) : undefined}
      timelineTrigger={summaryTogglesTimeline}
      activityInHeader={activityInHeader || compactInterruption}
      pinned={pinnedNodes}
      planPreferences={toolPreferences}
    />
  );

  return (
    <>
      {standard ? (
        <StandardProcessView
          message={message}
          avatar={avatarSlot}
          working={working}
          elapsedAt={elapsedAt}
          elapsedSeconds={elapsedSeconds}
          interrupted={compactInterruption}
          waitingForQuizContinue={waitingForQuizContinue}
          waitingForCommand={waitingForCommand}
          open={preference?.open ?? false}
          onOpenChange={(next) => savePreference({ open: next })}
          onOpenRequestDetails={onOpenRequestDetails}
          preferences={toolPreferences}
          renderPart={renderPart}
          renderSteer={renderSteer}
        />
      ) : canExpandProcess ? (
        <Collapsible.Root
          className="chat-process"
          data-message-id={message.messageId}
          data-density={compact ? 'compact' : undefined}
          data-interrupted={compactInterruption || undefined}
          open={open}
          onOpenChange={setProcessOpen}
        >
          <Collapsible.Trigger
            className={`chat-process-trigger${activityClass}`}
            type="button"
            ref={triggerRef}
          >
            {header}
            <ChevronRight aria-hidden="true" className="chat-process-chevron" />
          </Collapsible.Trigger>
          {!overviewInside && overview}
          {overviewInside && !open && pinnedNodes.length > 0 && (
            <div className="chat-process-overview">
              <div className="chat-process-pinned">{pinnedNodes}</div>
            </div>
          )}
          <Collapsible.Content
            onFocusCapture={() => {
              focusWithinProcess.current = true;
            }}
            onBlurCapture={(event) => {
              focusWithinProcess.current = event.currentTarget.contains(event.relatedTarget);
            }}
          >
            {interruptionRequest && (
              <InterruptedRequestNotice
                sessionId={message.sessionId}
                state={interruptionRequest}
                onOpen={onOpenRequestDetails}
              />
            )}
            {compactInterruption && overview}
            {hasTimeline ? (
              // 保持时间线容器位置，已有详情展开时跨到完成态仍保留焦点。
              <Collapsible.Root
                open={!summaryInside || timelineOpen}
                onOpenChange={(next) => savePreference({ timelineOpen: next })}
              >
                {summaryInside && overview}
                <Collapsible.Content>
                  <div
                    className={
                      compact || compactInterruption
                        ? 'chat-process-content chat-process-timeline'
                        : 'chat-process-content'
                    }
                  >
                    {processNodes}
                  </div>
                </Collapsible.Content>
              </Collapsible.Root>
            ) : (
              summaryInside && overview
            )}
          </Collapsible.Content>
        </Collapsible.Root>
      ) : (
        <div className="chat-process" data-interrupted={compactInterruption || undefined}>
          <div className={`chat-process-summary${activityClass}`}>{header}</div>
          {overview}
        </div>
      )}
      {compactInterruption && message.parts.some((part) => part.tool?.status === 'unknown') && (
        <ChatNotice
          className="chat-process-notice"
          role="status"
          title={t('chat.tools.errors.tool-result-unknown')}
        />
      )}
      {!standard &&
        answerParts.map((part) => (compact && part.kind === 'search' ? null : renderPart(part)))}
      {sources.length > 0 && <NativeSearchSources sources={sources} />}
      {generated.length > 0 && (
        <Suspense fallback={null}>
          <GeneratedImageGallery
            views={generated}
            sessionId={message.sessionId}
            messageId={message.messageId}
            selection={gallerySelection}
          />
        </Suspense>
      )}
      {!activityInHeader &&
        !standard &&
        working &&
        message.contextCompaction?.status !== 'running' &&
        !message.parts.some((part) => part.kind === 'tool' || part.text.trim()) && (
          <div className="chat-assistant-content">
            <span className="chat-thinking">
              <ProcessActivityIndicator active />
              {t('chat.generating')}
            </span>
          </div>
        )}
    </>
  );
});
