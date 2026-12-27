import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Check, SquareUserRound, UsersRound } from 'lucide-react';
import { ContextMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import type { MessageAttachment } from '../../../../shared/contracts/attachments';
import { CharacterAvatar } from '../../components/character-avatar';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { AttachmentList, ComposerAttachmentStrip } from '../chat/composer-attachments';
import type { ComposerAttachments } from '../chat/use-composer-attachments';
import { maxDepartmentNameLength } from './team-company-store';
import { TeamAutomationReceipt } from './team-automation-receipt';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';

export interface TeamPerson {
  id: string;
  name: string;
  avatar: string | null;
  cover: string | null;
}
export interface TeamMessage {
  ask?: import('../../../../shared/contracts/tools/tool').ChatToolView;
  automationId?: string;
  letter?: import('../../../../shared/contracts/team-messaging').TeamLetter;
  workTask?: import('../../../../shared/contracts/team-work').TeamWorkTask;
  attachments?: { sessionId: string; messageId: string; items: MessageAttachment[] };
  id: string;
  role: 'member' | 'user';
  text: string;
  at: number;
}
export const assistantId = 'assistant';
export const privateId = (id: string) => `member:${id}`;

export function TeamAvatar({
  people,
  assistant = false,
  group = people.length > 1,
}: {
  people: TeamPerson[];
  assistant?: boolean;
  group?: boolean;
}) {
  if (assistant)
    return (
      <span className="team-avatar team-avatar-assistant" aria-hidden="true">
        <SquareUserRound />
      </span>
    );
  if (group && !people.length)
    return (
      <span className="team-avatar" aria-hidden="true">
        <UsersRound size={20} />
      </span>
    );
  return (
    <span className={group ? 'team-avatar team-avatar-group' : 'team-avatar'} aria-hidden="true">
      {people.slice(0, 4).map((person) => (
        <CharacterAvatar
          key={person.id}
          src={person.avatar}
          className="team-portrait"
          fallback={<span>{Array.from(person.name)[0]}</span>}
        />
      ))}
    </span>
  );
}

const pickerLabels = {
  invite: {
    title: 'chat.team.inviteEmployees',
    help: 'chat.team.inviteHelp',
    confirm: 'chat.team.confirmInvite',
    error: 'chat.team.inviteError',
  },
  chat: {
    title: 'chat.team.newChat',
    help: 'chat.team.pickHelp',
    confirm: 'chat.team.start',
    error: 'chat.team.departmentError',
  },
  department: {
    title: 'chat.team.createDepartment',
    help: 'chat.team.departmentHelp',
    confirm: 'chat.team.createDepartment',
    error: 'chat.team.departmentError',
  },
  group: {
    title: 'chat.team.startGroup',
    help: 'chat.team.departmentHelp',
    confirm: 'chat.team.startGroup',
    error: 'chat.team.departmentError',
  },
  addMembers: {
    title: 'chat.team.addDepartmentMembers',
    help: 'chat.team.addDepartmentMembersHelp',
    confirm: 'chat.team.addDepartmentMembers',
    error: 'chat.team.departmentAddError',
  },
} as const;

export function TeamPicker({
  people,
  purpose,
  emptyLibrary = false,
  loadState,
  onRetry,
  onStart,
  onClose,
  onInvite,
  onRestoreFocus,
}: {
  people: TeamPerson[];
  purpose: keyof typeof pickerLabels;
  emptyLibrary?: boolean;
  loadState: 'loading' | 'ready' | 'failed';
  onRetry: () => void;
  onStart: (selection: TeamPerson[], departmentName: string) => Promise<void> | void;
  onClose: () => void;
  onInvite?: () => void;
  onRestoreFocus?: () => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const [ids, setIds] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = people.filter((person) => ids.includes(person.id));
  const inviting = purpose === 'invite';
  const department = purpose === 'department' || purpose === 'group';
  const groupChat = purpose === 'chat' && selected.length > 1;
  const creatingGroup = department || groupChat;
  const minimum = department ? 2 : 1;
  const needsInvite =
    !!onInvite &&
    (department || purpose === 'chat') &&
    people.length < minimum &&
    loadState === 'ready';
  const labels = pickerLabels[purpose];
  const emptyText = inviting
    ? emptyLibrary
      ? 'chat.team.noInstalledCards'
      : 'chat.team.allJoined'
    : purpose === 'addMembers'
      ? 'chat.team.noDepartmentCandidates'
      : 'chat.team.noMembers';
  async function confirm() {
    if (saving || selected.length < minimum || loadState !== 'ready') return;
    setSaving(true);
    setFailed(false);
    try {
      const departmentName = creatingGroup
        ? name.trim() ||
          new Intl.ListFormat(i18n.language, { style: 'short', type: 'conjunction' }).format(
            selected.map((person) => person.name),
          )
        : '';
      await onStart(selected, departmentName);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        className="team-picker"
        onCloseAutoFocus={(event) => {
          if (onRestoreFocus) {
            event.preventDefault();
            onRestoreFocus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t(labels.title)}</DialogTitle>
          <DialogDescription>{t(labels.help)}</DialogDescription>
        </DialogHeader>
        {creatingGroup && !needsInvite && (
          <label className="team-department-name">
            {t('chat.team.departmentName')} <small>{t('chat.team.optional')}</small>
            <Input
              value={name}
              maxLength={maxDepartmentNameLength}
              disabled={saving}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        )}
        {people.length ? (
          <div className="team-picker-list">
            {people.map((person) => (
              <label className="team-picker-person" key={person.id}>
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={ids.includes(person.id)}
                  onChange={(event) =>
                    setIds(
                      event.target.checked
                        ? [...ids, person.id]
                        : ids.filter((id) => id !== person.id),
                    )
                  }
                />
                <TeamAvatar people={[person]} />
                <span>{person.name}</span>
                <Check className="team-picker-check" aria-hidden="true" />
              </label>
            ))}
          </div>
        ) : (
          loadState !== 'failed' && (
            <p role="status">{t(loadState === 'loading' ? 'chat.team.loading' : emptyText)}</p>
          )
        )}
        {loadState === 'failed' && (
          <Button variant="outline" onClick={onRetry}>
            {t('chat.team.retry')}
          </Button>
        )}
        {failed && (
          <p role="alert" className="team-company-error">
            {t(labels.error)}
          </p>
        )}
        <DialogFooter>
          {(inviting || purpose === 'addMembers') && (
            <Button variant="ghost" disabled={saving} onClick={onClose}>
              {t(inviting ? 'chat.team.inviteLater' : 'chat.team.cancelCompany')}
            </Button>
          )}
          {needsInvite ? (
            <Button onClick={onInvite}>{t('chat.team.inviteEmployees')}</Button>
          ) : (
            <Button
              disabled={loadState !== 'ready' || selected.length < minimum || saving}
              onClick={() => void confirm()}
            >
              {t(groupChat ? 'chat.team.startGroup' : labels.confirm)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TeamChat({
  answeringOnboarding = false,
  readingSession,
  attachments,
  attachmentEditingDisabled = false,
  imageUnsupported = false,
  composerRef,
  busy = false,
  approval,
  feedback,
  replyIndicator,
  renderText,
  renderLetter,
  renderAsk,
  renderWorkTask,
  onOpenAutomation,
  characterUpgrade,
  dispatchAction,
  older,
  name,
  assistant,
  messages,
  draft,
  onDraft,
  onSend,
  onPick,
  hasMembers,
}: {
  answeringOnboarding?: boolean;
  attachments?: ComposerAttachments;
  attachmentEditingDisabled?: boolean;
  imageUnsupported?: boolean;
  composerRef?: React.Ref<HTMLTextAreaElement> | undefined;
  readingSession?: string | null;
  name: string;
  assistant: boolean;
  busy?: boolean;
  approval?: React.ReactNode;
  feedback?: React.ReactNode;
  replyIndicator?: React.ReactNode;
  onOpenAutomation?: (id: string) => void;
  renderAsk?: (ask: NonNullable<TeamMessage['ask']>) => React.ReactNode;
  renderLetter?: (letter: NonNullable<TeamMessage['letter']>) => React.ReactNode;
  renderWorkTask?: (task: NonNullable<TeamMessage['workTask']>) => React.ReactNode;
  renderText?: (text: string) => React.ReactNode;
  characterUpgrade?: React.ReactNode;
  dispatchAction?: React.ReactNode;
  older?: React.ReactNode;
  messages: TeamMessage[];
  draft: string;
  onDraft: (value: string) => void;
  onSend: () => void;
  onPick?: () => void;
  hasMembers: boolean;
}) {
  const { t, i18n } = useTranslation('shell');
  const { t: onboardingT } = useTranslation('teamOnboarding');
  const composing = useRef(false);
  const [dropping, setDropping] = useState(false);
  const timeline = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const last = messages.at(-1);
  const waiting = Boolean(replyIndicator);
  const sendLabel = t('chat.send');
  const canSend =
    !busy &&
    (answeringOnboarding
      ? Boolean(draft.trim())
      : !attachments?.uploading && Boolean(draft.trim() || attachments?.submission));
  useLayoutEffect(() => {
    if (timeline.current && follow.current)
      timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [
    last?.id,
    last?.text,
    last?.ask?.questionPending,
    last?.workTask?.updatedAt,
    waiting,
    attachments?.items.length,
  ]);
  const textarea = (
    <textarea
      ref={composerRef}
      rows={1}
      value={draft}
      aria-label={t('chat.team.messageTo', { name })}
      placeholder={
        answeringOnboarding
          ? onboardingT('answerPlaceholder')
          : attachments
            ? t(
                attachments.submission
                  ? 'chat.team.attachmentReadyPlaceholder'
                  : 'chat.team.attachmentPlaceholder',
              )
            : t('chat.team.messageTo', { name })
      }
      onChange={(event) => onDraft(event.target.value)}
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
        if (canSend) onSend();
      }}
    />
  );
  return (
    <>
      <div
        className="team-timeline"
        data-team-reading-session={readingSession || undefined}
        ref={timeline}
        onScroll={(event) => {
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 48;
        }}
      >
        <div className="team-transcript">
          <div className="team-date">
            {messages.length
              ? new Intl.DateTimeFormat(i18n.language, { month: 'long', day: 'numeric' }).format(
                  messages[0]!.at,
                )
              : t('chat.team.today')}
          </div>
          {assistant && (
            <>
              <p className="team-bubble">{t('chat.team.hello')}</p>
              {onPick && (
                <div className="team-bubble team-invitation">
                  <p>{t(hasMembers ? 'chat.team.invite' : 'chat.team.inviteFirst')}</p>
                  <button type="button" onClick={onPick}>
                    <UsersRound aria-hidden="true" />
                    {t(hasMembers ? 'chat.team.choose' : 'chat.team.inviteEmployees')}
                  </button>
                </div>
              )}
            </>
          )}
          <div role="log" aria-label={t('chat.team.messages')} className="team-message-log">
            {older}
            {messages.map((message) => {
              const sent = message.attachments;
              if (sent)
                return (
                  <div className="team-user-message" key={message.id}>
                    {message.text && (
                      <p className="team-bubble team-bubble-self">
                        {renderText ? renderText(message.text) : message.text}
                      </p>
                    )}
                    <AttachmentList
                      attachments={sent.items}
                      scopeFor={({ attachmentId }) => ({
                        scope: 'message',
                        sessionId: sent.sessionId,
                        messageId: sent.messageId,
                        attachmentId,
                      })}
                    />
                  </div>
                );
              return message.ask && renderAsk ? (
                renderAsk(message.ask)
              ) : message.workTask && renderWorkTask ? (
                renderWorkTask(message.workTask)
              ) : message.letter && renderLetter ? (
                renderLetter(message.letter)
              ) : message.automationId && onOpenAutomation ? (
                <TeamAutomationReceipt
                  key={message.id}
                  automationId={message.automationId}
                  onOpenAutomation={onOpenAutomation}
                >
                  {t('chat.tools.automationCreated', { title: message.text })}
                </TeamAutomationReceipt>
              ) : (
                <p
                  className={
                    message.role === 'user' ? 'team-bubble team-bubble-self' : 'team-bubble'
                  }
                  key={message.id}
                >
                  {renderText ? renderText(message.text) : message.text}
                </p>
              );
            })}
            {replyIndicator}
          </div>
        </div>
      </div>
      {approval}
      <form
        className="team-compose"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend && !composing.current) onSend();
        }}
      >
        {characterUpgrade}
        {dispatchAction}
        <div
          className={`team-compose-box${dropping && !attachmentEditingDisabled ? ' composer-drop-active' : ''}`}
          data-attachments={attachments?.items.length ? '' : undefined}
          onDragOver={(event) => {
            if (!attachments || !event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = attachmentEditingDisabled ? 'none' : 'copy';
            setDropping(!attachmentEditingDisabled);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false);
          }}
          onDrop={(event) => {
            setDropping(false);
            if (!attachments || !event.dataTransfer.files.length) return;
            event.preventDefault();
            if (!attachmentEditingDisabled)
              void attachments.addFiles([...event.dataTransfer.files]);
          }}
          onPasteCapture={(event) => {
            if (!attachments || !event.clipboardData.files.length) return;
            event.preventDefault();
            if (!attachmentEditingDisabled)
              void attachments.addFiles([...event.clipboardData.files]);
          }}
        >
          {attachments ? (
            <>
              <ComposerAttachmentStrip
                attachments={attachments}
                imageUnsupported={imageUnsupported}
                removalDisabled={attachmentEditingDisabled}
              />
              <ContextMenu.Root>
                <ContextMenu.Trigger asChild>{textarea}</ContextMenu.Trigger>
                <ContextMenu.Portal>
                  <ContextMenu.Content className="sidebar-menu-content" collisionPadding={8}>
                    <ContextMenu.Item
                      className="sidebar-menu-item"
                      disabled={attachmentEditingDisabled || attachments.uploading}
                      onSelect={() => void attachments.pick()}
                    >
                      {t('chat.uploadAttachmentPlaceholder')}
                    </ContextMenu.Item>
                  </ContextMenu.Content>
                </ContextMenu.Portal>
              </ContextMenu.Root>
            </>
          ) : (
            textarea
          )}
          <button
            className="team-send"
            type="submit"
            aria-label={sendLabel}
            title={sendLabel}
            disabled={!canSend}
          >
            <ScrapbookIcon name="send-message" fallback={ArrowUp} aria-hidden="true" />
          </button>
        </div>
        {feedback && <small>{feedback}</small>}
      </form>
    </>
  );
}
