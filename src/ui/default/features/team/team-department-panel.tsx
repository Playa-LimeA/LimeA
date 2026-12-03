import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '../../components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { TeamGroupReplyMode } from '../../../../shared/contracts/team-group';
import {
  maxDepartmentNameLength,
  renameCompanyDepartment,
  type TeamDepartment,
} from './team-company-store';
import { TeamAvatar, type TeamPerson } from './team-conversations';
import { TeamLibraryEmpty } from './team-details-panel';
import { TeamDepartmentMembers } from './team-department-members';
import { TeamGroupReplyModeMenu } from './team-group-reply-mode-menu';
import { TeamGroupFollowUps } from './team-group-follow-ups';
import { TeamGroupPluginSettings } from './team-group-plugin-settings';

export function TeamDepartmentPanel({
  department,
  companyMembers,
  loadState,
  onRetry,
  positions,
  replyMode,
  replyModeDisabled,
  replyModeError,
  onReplyMode,
  services,
  onOpenAutomation,
}: {
  department: TeamDepartment;
  companyMembers: TeamPerson[];
  loadState: 'loading' | 'ready' | 'failed';
  onRetry: () => void;
  positions: Record<string, string>;
  replyMode: TeamGroupReplyMode;
  replyModeDisabled: boolean;
  replyModeError: string | null;
  onReplyMode: (mode: TeamGroupReplyMode) => void;
  services: DesktopApi;
  onOpenAutomation: (id: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const composing = useRef(false);
  const titleButton = useRef<HTMLButtonElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const settled = useRef(false);
  const editing = draft !== null;
  const eligibleMembers = department.eligibleMemberIds.flatMap((id) => {
    const person = companyMembers.find((member) => member.id === id);
    return person ? [{ ...person, position: positions[id] ?? '' }] : [];
  });

  useLayoutEffect(() => {
    if (editing) {
      nameField.current?.focus();
      nameField.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      titleButton.current?.focus();
    }
  }, [editing]);

  function finish(keyboard: boolean) {
    settled.current = true;
    restoreFocus.current = keyboard && document.activeElement === nameField.current;
    setDraft(null);
  }

  async function save(keyboard: boolean) {
    if (draft === null || settled.current || composing.current) return;
    const name = draft.trim();
    if (!name || name === department.name) {
      finish(keyboard);
      return;
    }
    settled.current = true;
    setStatus('saving');
    try {
      await renameCompanyDepartment(department.id, name);
      finish(keyboard);
      setStatus('saved');
    } catch {
      settled.current = false;
      setStatus('failed');
    }
  }

  return (
    <>
      <header className="team-department-heading">
        <TeamAvatar
          group
          people={companyMembers.filter((person) => department.memberIds.includes(person.id))}
        />
        {editing ? (
          <Input
            ref={nameField}
            className="team-department-title-input"
            aria-label={t('chat.team.departmentName')}
            aria-invalid={status === 'failed' || undefined}
            maxLength={maxDepartmentNameLength}
            value={draft}
            readOnly={status === 'saving'}
            onChange={(event) => {
              setDraft(event.target.value);
              setStatus('idle');
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== 'Escape') return;
              event.stopPropagation();
              if (
                composing.current ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              event.preventDefault();
              if (settled.current) return;
              if (event.key === 'Escape') finish(true);
              else void save(true);
            }}
            onBlur={() => void save(false)}
          />
        ) : (
          <h2>
            <button
              type="button"
              ref={titleButton}
              title={t('chat.team.renameDepartment')}
              onClick={() => {
                settled.current = false;
                composing.current = false;
                setStatus('idle');
                setDraft(department.name);
              }}
            >
              {department.name}
            </button>
          </h2>
        )}
        {status === 'failed' && <small role="alert">{t('chat.team.departmentRenameError')}</small>}
        {status === 'saved' && (
          <span className="sr-only" role="status">
            {t('chat.team.departmentRenamed')}
          </span>
        )}
      </header>
      <Tabs defaultValue="details" className="team-badge-tabs team-department-tabs">
        <TabsList aria-label={t('chat.team.departmentDetails')}>
          <TabsTrigger value="details">{t('chat.team.detailsTab')}</TabsTrigger>
          <TabsTrigger value="library">{t('chat.team.libraryTab')}</TabsTrigger>
          <TabsTrigger value="members">{t('chat.team.membersTab')}</TabsTrigger>
          <TabsTrigger value="settings">{t('chat.team.groupSettingsTab')}</TabsTrigger>
        </TabsList>
        <TabsContent value="details">
          <p className="team-department-summary">
            {t('chat.team.departmentSize', { count: department.memberIds.length })}
          </p>
        </TabsContent>
        <TabsContent value="library">
          <TeamLibraryEmpty />
        </TabsContent>
        <TabsContent value="members">
          <TeamDepartmentMembers
            department={department}
            companyMembers={companyMembers}
            loadState={loadState}
            onRetry={onRetry}
          />
        </TabsContent>
        <TabsContent value="settings">
          <div className="team-department-reply-setting">
            <span>{t('chat.team.groupChat.replyModeLabel')}</span>
            <TeamGroupReplyModeMenu
              mode={replyMode}
              members={eligibleMembers}
              eligibleMemberIds={department.eligibleMemberIds}
              disabled={replyModeDisabled}
              onChange={onReplyMode}
            />
            {replyModeError && (
              <small role="alert">
                {t(
                  replyModeError === 'team-group-reply-mode-changed'
                    ? 'chat.team.groupChat.replyModeChanged'
                    : 'chat.team.groupChat.actionError',
                )}
              </small>
            )}
          </div>
          <TeamGroupPluginSettings key={department.id} roomId={department.id} services={services} />
          <TeamGroupFollowUps
            department={department}
            companyMembers={companyMembers}
            services={services}
            onOpenAutomation={onOpenAutomation}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}
