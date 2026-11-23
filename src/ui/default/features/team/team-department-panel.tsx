import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import {
  maxDepartmentNameLength,
  renameCompanyDepartment,
  type TeamDepartment,
} from './team-company-store';
import { TeamAvatar, type TeamPerson } from './team-conversations';
import { TeamLibraryEmpty } from './team-details-panel';
import { TeamDepartmentMembers } from './team-department-members';

export function TeamDepartmentPanel({
  department,
  companyMembers,
  loadState,
  onRetry,
}: {
  department: TeamDepartment;
  companyMembers: TeamPerson[];
  loadState: 'loading' | 'ready' | 'failed';
  onRetry: () => void;
}) {
  const { t } = useTranslation('shell');
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const composing = useRef(false);
  const value = draft ?? department.name;
  const name = value.trim();
  const canSave =
    !!name &&
    name !== department.name &&
    name.length <= maxDepartmentNameLength &&
    status !== 'saving';

  async function save() {
    if (!canSave || composing.current) return;
    setStatus('saving');
    try {
      await renameCompanyDepartment(department.id, name);
      setDraft(null);
      setStatus('saved');
    } catch {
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
        <h2>{department.name}</h2>
      </header>
      <Tabs defaultValue="details" className="team-badge-tabs team-department-tabs">
        <TabsList aria-label={t('chat.team.departmentDetails')}>
          <TabsTrigger value="details">{t('chat.team.detailsTab')}</TabsTrigger>
          <TabsTrigger value="library">{t('chat.team.libraryTab')}</TabsTrigger>
          <TabsTrigger value="members">{t('chat.team.membersTab')}</TabsTrigger>
        </TabsList>
        <TabsContent value="details">
          <form
            className="team-department-form"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className="team-department-name">
              {t('chat.team.departmentName')}
              <Input
                value={value}
                required
                maxLength={maxDepartmentNameLength}
                disabled={status === 'saving'}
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
                  if (
                    composing.current ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229
                  ) {
                    if (event.key === 'Enter') event.preventDefault();
                    if (event.key === 'Escape') event.stopPropagation();
                  }
                }}
              />
            </label>
            <div className="team-department-save">
              {status === 'saved' && (
                <small role="status">{t('chat.team.departmentRenamed')}</small>
              )}
              {status === 'failed' && (
                <small role="alert">{t('chat.team.departmentRenameError')}</small>
              )}
              <Button size="sm" type="submit" disabled={!canSave}>
                {t('chat.team.saveCompany')}
              </Button>
            </div>
          </form>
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
      </Tabs>
    </>
  );
}
