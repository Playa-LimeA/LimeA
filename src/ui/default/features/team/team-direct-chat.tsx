import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Terminal } from 'lucide-react';
import { ConversationCharacterUpgrade } from '../chat/conversation-character-upgrade';
import type { TeamDirectSummary } from '../../../../shared/contracts/team-direct';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { SpeechAutoReader } from '../speech/speech-auto-reader';
import { useSessionConversation } from '../chat/use-session-conversation';
import { AttachmentServicesContext } from '../chat/composer-attachments';
import type { ComposerAttachments } from '../chat/use-composer-attachments';
import { TeamChat, type TeamMessage, type TeamPerson } from './team-conversations';
import { useTeamLetters, teamTranscript, TeamLetterRow } from './team-letters';
import { teamMemberMentions } from './team-member-mentions';
import { TeamQuestion } from './team-question';
import { onboardingView } from './team-onboarding';
import { draftAnswer, empty } from '../chat/question-draft';
import { TeamReplyIndicator } from './team-reply-indicator';
import { ToolApprovalPrompt } from '../chat/tool-approval';
import { ModelProfileSelector } from '../chat/model-profile-selector';
import { useComposerReasoning } from '../chat/use-composer-reasoning';
import { useTeamReasoning } from './team-reasoning';
import type { TeamModelPicker } from './use-team-model-picker';
import {
  TeamWorkControls,
  TeamWorkReceipt,
  useTeamWorkAgent,
  useTeamWorkTasks,
} from './team-work-dispatch';
import { githubSkillDraftUrl } from '../../../../shared/contracts/team-skills';
import {
  TeamGithubSkillDialog,
  type TeamGithubSkillDialogHandle,
} from './team-github-skill-dialog';
import { useTeamWorkProject } from './team-work-project';
import type { PermissionMode, Workspace } from '../../../../shared/contracts/workspaces';

interface DirectChatProps {
  attachments: ComposerAttachments;
  composerRef?: React.Ref<HTMLTextAreaElement>;
  installGithubSkills?: boolean;
  onOpenAutomation: (id: string) => void;
  onOpenWork: (sessionId: string) => void;
  services: DesktopApi;
  active: boolean;
  picker: TeamModelPicker;
  settingsTarget: HTMLElement | null;
  summary: TeamDirectSummary | undefined;
  characterId: string;
  name: string;
  assistant: boolean;
  welcome: TeamMessage[];
  draft: string;
  onDraft: (text: string) => void;
  onAccepted: (text: string) => void;
  hasMembers: boolean;
  members: TeamPerson[];
  onOpenMember: (id: string) => void;
  onPick?: () => void;
  directoryLoading: boolean;
  directoryFailed: boolean;
  refresh: () => void;
}

export function TeamModelLoading({ failed, retry }: { failed: boolean; retry: () => void }) {
  const { t } = useTranslation('shell');
  return (
    <div className="team-company-status" role="status">
      {failed ? (
        <button type="button" onClick={retry}>
          {t('chat.team.retryModels')}
        </button>
      ) : (
        t('chat.team.loading')
      )}
    </div>
  );
}

export function TeamDirectChat({
  attachments,
  composerRef,
  installGithubSkills = false,
  services,
  active,
  picker,
  settingsTarget,
  summary,
  characterId,
  name,
  assistant,
  welcome,
  draft,
  onDraft,
  onAccepted,
  hasMembers,
  members,
  onOpenAutomation,
  onOpenWork,
  onOpenMember,
  onPick,
  directoryLoading,
  directoryFailed,
  refresh,
}: DirectChatProps) {
  const { t } = useTranslation('shell');
  const [accepted, setAccepted] = useState<{ sessionId: string; runId: string } | null>(null);
  const renderText = useMemo(
    () => teamMemberMentions(members, onOpenMember),
    [members, onOpenMember],
  );
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<
    | ''
    | 'chat.team.modelRequired'
    | 'chat.team.sessionBusy'
    | 'chat.team.sendFailed'
    | 'chat.team.attachmentImageBudget'
    | 'chat.team.externalAgents.dispatchTextOnly'
  >('');
  const pending = useRef(false);
  const attempt = useRef<{
    text: string;
    workspaceId: string | undefined;
    projectRevision: number | undefined;
    permissionMode: PermissionMode | undefined;
    modelKey: string;
    attachmentsKey: string | undefined;
    agentRevision: number;
    externalWorkRequested: boolean;
    key: string;
  } | null>(null);
  const target = accepted?.sessionId ?? summary?.sessionId ?? null;
  useEffect(() => {
    if (!active || !target) return;
    return services.onChatEvent((event) => {
      if (event.type === 'team-notice-started' && event.sessionId === target)
        setAccepted({ sessionId: event.sessionId, runId: event.runId });
    });
  }, [services, active, target]);
  const thread = useSessionConversation(services, target, active, {
    conversationMode: 'chat',
    reloadKey: accepted?.runId ?? null,
  });
  const loading = directoryLoading || (!!target && thread.loading);
  const inbox = useTeamLetters(services, characterId, active);
  const workTasks = useTeamWorkTasks(services, characterId, target, active, thread.running);
  const historyFailed = inbox.failed || directoryFailed || thread.error === 'messages-load-failed';
  const onboarding = onboardingView(thread.messages, thread.running);
  const busy = sending || loading || (!!target && thread.running);
  const answerBlocked = sending || loading || historyFailed;
  const workProject = useTeamWorkProject();
  const workChoice = workProject.choices.get(characterId);
  const [permissionOverride, setPermissionOverride] = useState<{
    workspace: Workspace;
    mode: PermissionMode;
  } | null>(null);
  const permission =
    permissionOverride?.workspace === workChoice?.workspace ? permissionOverride : null;
  const refreshWorkProject = workProject.refresh;
  useEffect(() => {
    if (active) void refreshWorkProject(characterId);
  }, [active, characterId, refreshWorkProject]);
  const preferences = useTeamReasoning();
  const choice = preferences.choices[characterId];
  const { activeProfileId, offeringId, profiles } = picker.settings;
  const providerId = profiles.find((entry) => entry.profileId === activeProfileId)?.providerId;
  const model = useMemo(
    () =>
      picker.vendors
        .flatMap((vendor) => vendor.channels)
        .find((channel) => channel.providerId === providerId)
        ?.models.find((option) => option.offeringId === offeringId),
    [picker.vendors, providerId, offeringId],
  );
  const { control, reasoningLevel, showReasoning } = useComposerReasoning({
    modelSettings: picker.settings,
    selectedModel: model,
    sessionReasoningLevel: choice?.level ?? summary?.reasoningLevel ?? null,
    disabled: busy || picker.pending || historyFailed,
    onReasoningSelectionChange: ({ level }) => preferences.change(characterId, target, level),
    triggerLabel: t('chat.team.thinkingLabel'),
  });
  const workAgent = useTeamWorkAgent(services, characterId, active);
  const [externalRequest, setExternalRequest] = useState<string | null>(null);
  const externalRequestKey =
    workAgent.agentId && workChoice?.workspace
      ? JSON.stringify([
          workAgent.agentId,
          workAgent.changed,
          workChoice.workspace.workspaceId,
          workChoice.workspace.revision,
        ])
      : null;
  const externalWorkRequested =
    externalRequestKey !== null && externalRequest === externalRequestKey;
  const controlsBusy =
    picker.pending || choice?.saving || !workChoice || workChoice.saving || workAgent.saving;
  const githubSkillDialog = useRef<TeamGithubSkillDialogHandle | null>(null);
  const allowGithubSkills = active && installGithubSkills;
  const githubSkillUrl =
    !externalWorkRequested && allowGithubSkills && !attachments.items.length
      ? githubSkillDraftUrl(draft)
      : null;
  async function send() {
    if (onboarding.directAnswer) {
      const text = draft.trim();
      if (!text || pending.current || answerBlocked) return;
      if (text.length > 2000) {
        setSendError('chat.team.sendFailed');
        return;
      }
      pending.current = true;
      setSending(true);
      setSendError('');
      try {
        const { questionId, question } = onboarding.directAnswer;
        await services.answerQuestion({
          questionId,
          answers: [draftAnswer(question, { ...empty(), other: true, custom: text })],
        });
        onAccepted(draft);
      } catch {
        setSendError('chat.team.sendFailed');
      } finally {
        pending.current = false;
        setSending(false);
      }
      return;
    }
    if (onboarding.waitingForAnswer) return;
    if (attachments.uploading) return;
    if (githubSkillUrl) {
      githubSkillDialog.current?.open(githubSkillUrl, draft);
      return;
    }
    const text = draft.trim();
    const submission = attachments.submission;
    if (
      (!text && !submission) ||
      pending.current ||
      busy ||
      controlsBusy ||
      picker.isSaving() ||
      workAgent.isSaving() ||
      historyFailed
    )
      return;
    const workSelection = workProject.current(characterId);
    if (!workSelection || workSelection !== workChoice || workSelection.saving) return;
    if (!picker.settings.configured || !activeProfileId || !offeringId) {
      setSendError('chat.team.modelRequired');
      return;
    }
    if (externalWorkRequested && (!text || attachments.items.length)) {
      setSendError('chat.team.externalAgents.dispatchTextOnly');
      return;
    }
    pending.current = true;
    setSending(true);
    setSendError('');
    thread.clearError();
    // With an external default, ordinary conversation carries no Work dispatch authority.
    const dispatch = externalWorkRequested || workAgent.agentId === null;
    const workspaceId = dispatch ? workSelection.workspace?.workspaceId : undefined;
    const projectRevision = dispatch ? workSelection.workspace?.revision : undefined;
    const permissionMode = dispatch && !externalWorkRequested ? permission?.mode : undefined;
    const chosenReasoning = showReasoning && reasoningLevel ? reasoningLevel : undefined;
    const modelKey = JSON.stringify([activeProfileId, offeringId, chosenReasoning]);
    const attachmentsKey = submission ? JSON.stringify(submission) : undefined;
    if (
      attempt.current?.text !== text ||
      attempt.current.workspaceId !== workspaceId ||
      attempt.current.projectRevision !== projectRevision ||
      attempt.current.permissionMode !== permissionMode ||
      attempt.current.modelKey !== modelKey ||
      attempt.current.attachmentsKey !== attachmentsKey ||
      attempt.current.agentRevision !== workAgent.changed ||
      attempt.current.externalWorkRequested !== externalWorkRequested
    )
      attempt.current = {
        text,
        workspaceId,
        projectRevision,
        permissionMode,
        modelKey,
        attachmentsKey,
        agentRevision: workAgent.changed,
        externalWorkRequested,
        key: crypto.randomUUID(),
      };
    try {
      const result = await services.startTeamDirectRun({
        characterId,
        requestKey: attempt.current.key,
        content: text,
        ...submission,
        modelSelection: { profileId: activeProfileId, offeringId },
        ...(chosenReasoning ? { reasoningLevel: chosenReasoning } : {}),
        ...(externalWorkRequested ? { externalWorkRequested: true as const } : {}),
        ...(workspaceId && {
          workDispatch: {
            workspaceId,
            ...(projectRevision === undefined ? {} : { projectRevision }),
            ...(permissionMode && { permissionMode }),
          },
        }),
      });
      attempt.current = null;
      setExternalRequest((current) => (current === externalRequest ? null : current));
      setAccepted({ sessionId: result.session.sessionId, runId: result.run.runId });
      preferences.admitted(characterId, result.session.reasoningLevel ?? null, choice);
      setPermissionOverride((current) => (current === permission ? null : current));
      if (attachments.items.length) attachments.clear(attachments.sessionKey);
      onAccepted(draft);
      refresh();
    } catch (error) {
      const code = error instanceof Error ? ('code' in error ? error.code : error.message) : '';
      if (code === 'external-work-confirmation-cancelled') return;
      if (code === 'team-work-project') void refreshWorkProject(characterId);
      setSendError(
        code === 'model-not-configured'
          ? 'chat.team.modelRequired'
          : code === 'session-busy'
            ? 'chat.team.sessionBusy'
            : code === 'attachment-image-budget-exceeded'
              ? 'chat.team.attachmentImageBudget'
              : 'chat.team.sendFailed',
      );
      refresh();
    } finally {
      pending.current = false;
      setSending(false);
    }
  }
  const transcript = teamTranscript(thread.messages, inbox.letters, workTasks);
  const messages = [...(onboarding.hideWelcome || transcript.length ? [] : welcome), ...transcript];
  const lastReply = thread.messages.at(-1);
  const interrupted = lastReply?.role === 'assistant' && lastReply.status === 'interrupted';
  const waitingForText =
    active &&
    thread.running &&
    !historyFailed &&
    !thread.error &&
    !lastReply?.teamReceiptOnly &&
    !lastReply?.parts.some((part) => part.tool?.questionPending || part.tool?.approvalPending) &&
    (lastReply?.role === 'user' || (lastReply?.status === 'partial' && !lastReply.content.trim()));
  const error = historyFailed
    ? 'chat.team.historyFailed'
    : sendError ||
      (choice?.failed ? 'chat.errors.reasoningSaveFailed' : '') ||
      ((thread.error || interrupted) && !sending && !onboarding.quietFailure
        ? 'chat.team.replyFailed'
        : '');
  return (
    <AttachmentServicesContext.Provider value={services}>
      {active && !historyFailed && (
        <SpeechAutoReader
          sessionId={target}
          messages={thread.messages}
          loading={loading}
          freshRunId={accepted?.runId ?? null}
        />
      )}
      <TeamChat
        answeringOnboarding={!!onboarding.directAnswer}
        readingSession={active && !loading && !historyFailed ? target : null}
        attachments={attachments}
        attachmentEditingDisabled={sending || onboarding.waitingForAnswer || externalWorkRequested}
        dispatchAction={
          externalRequestKey &&
          !onboarding.waitingForAnswer && (
            <button
              type="button"
              className="team-external-dispatch-toggle"
              aria-pressed={externalWorkRequested}
              disabled={
                busy ||
                controlsBusy ||
                historyFailed ||
                (!externalWorkRequested && (attachments.items.length > 0 || attachments.uploading))
              }
              onClick={() => {
                setExternalRequest(externalWorkRequested ? null : externalRequestKey);
                setSendError('');
              }}
            >
              <Terminal aria-hidden="true" className="size-icon-sm" />
              {t('chat.team.externalAgents.dispatchMessage')}
            </button>
          )
        }
        imageUnsupported={!model?.supportsVision}
        composerRef={composerRef}
        onOpenAutomation={onOpenAutomation}
        name={name}
        assistant={assistant}
        messages={messages}
        renderText={renderText}
        renderAsk={(tool) => (
          <TeamQuestion
            key={tool.executionId}
            tool={tool}
            interactive={active && thread.running && !loading && !historyFailed}
            services={services}
          />
        )}
        renderLetter={(letter) => (
          <TeamLetterRow
            key={letter.executionId}
            letter={letter}
            characterId={characterId}
            members={members}
            onOpenMember={onOpenMember}
          />
        )}
        renderWorkTask={(task) => (
          <TeamWorkReceipt key={task.taskId} task={task} onOpenWork={onOpenWork} />
        )}
        replyIndicator={
          waitingForText && <TeamReplyIndicator key={lastReply.runId} runId={lastReply.runId} />
        }
        approval={
          active &&
          target &&
          thread.running && (
            <ToolApprovalPrompt key={target} services={services} sessionId={target} running />
          )
        }
        draft={draft}
        onDraft={onDraft}
        onSend={() => void send()}
        hasMembers={hasMembers}
        {...(onPick ? { onPick } : {})}
        busy={
          onboarding.waitingForAnswer
            ? !onboarding.directAnswer || answerBlocked
            : !githubSkillUrl && (busy || controlsBusy || historyFailed)
        }
        characterUpgrade={
          summary && (
            <ConversationCharacterUpgrade
              services={services}
              sessionId={summary.sessionId}
              revision={summary.characterRevision}
              latestRevision={summary.latestCharacterRevision}
              busy={busy}
              onRefresh={refresh}
            />
          )
        }
        feedback={
          error ? (
            <span role="alert">
              {t(error)}
              {historyFailed && (
                <button
                  type="button"
                  className="team-note-button"
                  onClick={() => {
                    refresh();
                    thread.retry();
                    inbox.retry();
                  }}
                >
                  {t('chat.team.retry')}
                </button>
              )}
            </span>
          ) : loading ? (
            <span role="status">{t('chat.team.loading')}</span>
          ) : null
        }
        older={
          thread.hasOlder && (
            <button
              type="button"
              className="team-note-button"
              disabled={thread.loadingOlder}
              onClick={() => void thread.loadOlder()}
            >
              {t('chat.loadOlder')}
            </button>
          )
        }
      />
      {allowGithubSkills && (
        <TeamGithubSkillDialog
          ref={githubSkillDialog}
          services={services}
          characterId={characterId}
          name={name}
          onAccepted={onAccepted}
        />
      )}
      {active &&
        settingsTarget &&
        createPortal(
          <div className="team-chat-settings">
            <section className="team-settings-section" aria-label={t('chat.team.replySettings')}>
              <h3>{t('chat.team.replySettings')}</h3>
              <div className="team-settings-row">
                <span>{t('chat.team.replyModel')}</span>
                <ModelProfileSelector
                  vendors={picker.vendors}
                  settings={picker.settings}
                  disabled={busy || picker.pending}
                  onSelect={picker.select}
                  onOpenSettings={picker.openSettings}
                  followDefault={{ active: picker.followsDefault, select: picker.followDefault }}
                />
              </div>
              {control && (
                <div className="team-settings-row">
                  <span>{t('chat.team.thinkingLabel')}</span>
                  {control}
                </div>
              )}
            </section>
            <section className="team-settings-section" aria-label={t('chat.team.dispatchSettings')}>
              <h3>{t('chat.team.dispatchSettings')}</h3>
              <TeamWorkControls
                key={characterId}
                services={services}
                characterId={characterId}
                active={active}
                workspaceDisabled={!workChoice || workChoice.saving}
                disabled={busy || controlsBusy || historyFailed}
                workspace={workChoice?.workspace ?? null}
                permissionMode={permission?.mode ?? null}
                projectError={workChoice?.error ?? null}
                onSelect={workProject.select}
                onPermissionChange={(mode) => {
                  if (workChoice?.workspace)
                    setPermissionOverride(mode ? { workspace: workChoice.workspace, mode } : null);
                }}
                onRetry={() => refreshWorkProject(characterId)}
                agent={workAgent}
              />
            </section>
          </div>,
          settingsTarget,
        )}
    </AttachmentServicesContext.Provider>
  );
}
