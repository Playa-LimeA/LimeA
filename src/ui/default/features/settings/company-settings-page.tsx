import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useCallback, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Plus, UserRoundPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ExternalAgentId } from '../../../../shared/contracts/external-agents';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { TeamCompanyForm, TeamCompanyLoading } from '../team/team-company-form';
import {
  createCompanyDepartment,
  inviteToCompany,
  loadCompany,
  saveCompanyMemberPosition,
  saveCompanyProfile,
  useTeamCompany,
  type TeamCompany,
} from '../team/team-company-store';
import { TeamAvatar, TeamPicker, type TeamPerson } from '../team/team-conversations';
import { useTeamMembers } from '../team/use-team-members';
import { CompanyMemberPositionEditor } from './company-member-position-editor';
import { CompanyExternalAgentDetails, CompanyExternalAgents } from './company-external-agents';
import { CompanyBadgePreview, CompanyProfileEditor } from './company-profile-editor';
import './company-settings-page.css';

type CompanyView =
  | 'overview'
  | 'profile'
  | 'members'
  | 'departments'
  | { memberId: string }
  | { engine: ExternalAgentId };
type MembersState = ReturnType<typeof useTeamMembers>;

export function CompanySettingsPage({
  services,
  onOpenDepartment,
}: {
  services: DesktopApi;
  onOpenDepartment: (id: string) => void;
}) {
  const { t } = useTranslation('shell');
  const { company, failed, departmentsFailed } = useTeamCompany();
  const team = useTeamMembers(services, !!company, company?.memberIds);
  const { members, candidates, emptyLibrary, loadState, reload } = team;
  const [view, setView] = useState<CompanyView>('overview');
  const [profileDirty, setProfileDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [picker, setPicker] = useState<'invite' | 'department' | null>(null);
  const onDirtyChange = useCallback((dirty: boolean) => setProfileDirty(dirty), []);

  function leave() {
    setConfirmDiscard(false);
    setProfileDirty(false);
    setView('overview');
  }
  function goBack() {
    if (view === 'profile' && profileDirty) setConfirmDiscard(true);
    else leave();
  }

  const editingMember =
    typeof view === 'object' && 'memberId' in view && view.memberId !== company?.assistantMemberId
      ? members.find((member) => member.id === view.memberId)
      : undefined;

  let content: ReactNode;
  if (company === undefined) content = <TeamCompanyLoading failed={failed} />;
  else if (!company)
    content = (
      <TeamCompanyForm
        key="create"
        inSettings
        profile={null}
        onSave={(draft) => saveCompanyProfile(draft, true)}
      />
    );
  else if (view === 'overview')
    content = <CompanyOverview company={company} team={team} onOpen={setView} />;
  else if (editingMember)
    content = (
      <CompanyMemberPositionEditor
        key={editingMember.id}
        person={editingMember}
        services={services}
        position={company.memberPositions[editingMember.id]}
        onBack={() => setView('members')}
        onSave={async (position) => {
          await saveCompanyMemberPosition(editingMember.id, position);
          setView((current) => (current === view ? 'members' : current));
        }}
      />
    );
  else
    content = (
      <>
        <Button className="company-settings-back" variant="ghost" size="sm" onClick={goBack}>
          <ArrowLeft aria-hidden="true" />
          {t('chat.team.backToCompany')}
        </Button>
        {view === 'profile' ? (
          <>
            <header className="settings-page-header">
              <h1>{t('chat.team.companyProfile')}</h1>
              <p>{t('chat.team.editCompanyHelp')}</p>
            </header>
            <CompanyProfileEditor
              profile={company}
              assistantChoices={{ members, loadState }}
              onSave={(draft) => saveCompanyProfile(draft, false)}
              onDirtyChange={onDirtyChange}
            />
          </>
        ) : typeof view === 'object' && 'engine' in view ? (
          <CompanyExternalAgentDetails key={view.engine} engine={view.engine} services={services} />
        ) : view !== 'departments' ? (
          <CompanyMembers
            company={company}
            team={team}
            onInvite={() => setPicker('invite')}
            onOpenPosition={(memberId) => setView({ memberId })}
          />
        ) : (
          <CompanyDepartments
            company={company}
            members={members}
            failed={departmentsFailed}
            onCreate={() => setPicker('department')}
            onOpenDepartment={onOpenDepartment}
          />
        )}
      </>
    );

  return (
    <div className="settings-page company-settings-page">
      <div className="settings-page-content">
        {content}
        {picker && (
          <TeamPicker
            key={picker}
            purpose={picker}
            people={picker === 'invite' ? candidates : members}
            emptyLibrary={emptyLibrary}
            loadState={loadState}
            onRetry={reload}
            onClose={() => setPicker(null)}
            onInvite={() => setPicker('invite')}
            onStart={async (selection, departmentName) => {
              const ids = selection.map((person) => person.id);
              if (picker === 'invite') await inviteToCompany(ids);
              else await createCompanyDepartment(departmentName, ids);
              setPicker(null);
            }}
          />
        )}
      </div>
      <Dialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('chat.team.discardCompanyTitle')}</DialogTitle>
            <DialogDescription>{t('chat.team.discardCompanyDescription')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDiscard(false)}>
              {t('chat.team.keepEditing')}
            </Button>
            <Button onClick={leave}>{t('chat.team.discardChanges')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CompanyOverview({
  company,
  team,
  onOpen,
}: {
  company: TeamCompany;
  team: MembersState;
  onOpen: (view: CompanyView) => void;
}) {
  const { t } = useTranslation('shell');
  const { members, loadState } = team;
  const assistant = members.find((person) => person.id === company.assistantMemberId);
  const departmentPreview = company.departments
    .slice(0, 2)
    .map((department) => department.name)
    .join('、');
  return (
    <>
      <header className="settings-page-header">
        <h1>{t('settings.company')}</h1>
        <p>{t('chat.team.editCompanyHelp')}</p>
      </header>
      <button
        type="button"
        className="settings-preference-group company-overview-profile"
        onClick={() => onOpen('profile')}
      >
        <CompanyBadgePreview
          name={company.name}
          icon={company.icon}
          cover={company.cover}
          compact
        />
        <span className="company-overview-copy">
          <small>{t('chat.team.companyProfile')}</small>
          <strong>{company.name}</strong>
          <span>
            {company.assistantMemberId
              ? t('chat.team.namedAssistant', {
                  name: assistant?.name ?? t('chat.assistantPage.title'),
                })
              : t('chat.team.defaultAssistant')}
          </span>
        </span>
        <ChevronRight className="company-overview-chevron" aria-hidden="true" />
      </button>
      <div className="settings-preference-group company-overview-links">
        <button type="button" className="company-overview-row" onClick={() => onOpen('members')}>
          <strong>{t('chat.team.companyMembers')}</strong>
          <span className="company-overview-avatars">
            {loadState === 'ready' &&
              members.slice(0, 5).map((person) => <TeamAvatar key={person.id} people={[person]} />)}
          </span>
          <small>{t('chat.team.departmentSize', { count: company.memberIds.length })}</small>
          <ChevronRight className="company-overview-chevron" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="company-overview-row"
          onClick={() => onOpen('departments')}
        >
          <strong>{t('chat.team.departments')}</strong>
          <span className="company-overview-summary">{departmentPreview}</span>
          <small>{t('chat.team.departmentCount', { count: company.departments.length })}</small>
          <ChevronRight className="company-overview-chevron" aria-hidden="true" />
        </button>
      </div>
      <CompanyExternalAgents onOpen={(engine) => onOpen({ engine })} />
    </>
  );
}

function CompanyMembers({
  company,
  team,
  onInvite,
  onOpenPosition,
}: {
  company: TeamCompany;
  team: MembersState;
  onInvite: () => void;
  onOpenPosition: (memberId: string) => void;
}) {
  const { t } = useTranslation('shell');
  const { members, loadState, reload } = team;
  const ordered = [...members].sort(
    (a, b) =>
      Number(b.id === company.assistantMemberId) - Number(a.id === company.assistantMemberId),
  );
  return (
    <section className="company-settings-section" aria-label={t('chat.team.companyMembers')}>
      <header className="settings-page-header company-settings-title-row">
        <h1>{t('chat.team.companyMembers')}</h1>
        <Button type="button" size="sm" variant="outline" onClick={onInvite}>
          <ScrapbookIcon name="add-user" fallback={UserRoundPlus} />
          {t('chat.team.inviteEmployees')}
        </Button>
      </header>
      {loadState === 'failed' ? (
        <Button type="button" variant="outline" onClick={reload}>
          {t('chat.team.retry')}
        </Button>
      ) : loadState === 'loading' ? (
        <p className="company-settings-empty" role="status">
          {t('chat.team.loading')}
        </p>
      ) : ordered.length ? (
        <ul className="settings-preference-group company-settings-list">
          {ordered.map((person) => {
            const assistant = person.id === company.assistantMemberId;
            const position = assistant
              ? t('chat.team.assistantTag')
              : company.memberPositions[person.id]?.title || t('chat.team.defaultMemberPosition');
            const row = (
              <>
                <TeamAvatar people={[person]} />
                <span className="company-member-name">{person.name}</span>
                <small className="company-member-tag">{position}</small>
              </>
            );
            return (
              <li key={person.id}>
                {assistant ? (
                  <div className="company-member-row">{row}</div>
                ) : (
                  <button
                    type="button"
                    className="company-member-row"
                    onClick={() => onOpenPosition(person.id)}
                  >
                    {row}
                    <ChevronRight className="company-overview-chevron" aria-hidden="true" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="company-settings-empty">{t('chat.team.noMembers')}</p>
      )}
    </section>
  );
}

function CompanyDepartments({
  company,
  members,
  failed,
  onCreate,
  onOpenDepartment,
}: {
  company: TeamCompany;
  members: TeamPerson[];
  failed: boolean;
  onCreate: () => void;
  onOpenDepartment: (id: string) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <section className="company-settings-section" aria-label={t('chat.team.departments')}>
      <header className="settings-page-header company-settings-title-row">
        <h1>{t('chat.team.departments')}</h1>
        <Button type="button" size="sm" variant="outline" onClick={onCreate} disabled={failed}>
          <Plus aria-hidden="true" />
          {t('chat.team.createDepartment')}
        </Button>
      </header>
      {failed && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void loadCompany({ preserveOnFailure: true })}
        >
          {t('chat.team.groupChat.retryDepartments')}
        </Button>
      )}
      {company.departments.length ? (
        <ul className="settings-preference-group company-settings-list">
          {company.departments.map((department) => (
            <li key={department.id}>
              <button
                type="button"
                className="team-department-link"
                onClick={() => onOpenDepartment(department.id)}
              >
                <TeamAvatar
                  group
                  people={members.filter((person) => department.memberIds.includes(person.id))}
                />
                <span>
                  <strong>{department.name}</strong>
                  <small>
                    {t('chat.team.departmentSize', { count: department.memberIds.length })}
                  </small>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : !failed ? (
        <p className="company-settings-empty">{t('chat.team.noDepartments')}</p>
      ) : null}
    </section>
  );
}
