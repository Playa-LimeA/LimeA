import { useState } from 'react';
import { ChevronRight, Plus, UserRoundPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { Button } from '../../components/ui/button';
import { TeamCompanyForm, TeamCompanyLoading } from '../team/team-company-form';
import {
  createCompanyDepartment,
  inviteToCompany,
  saveCompanyProfile,
  useTeamCompany,
} from '../team/team-company-store';
import { TeamAvatar, TeamPicker } from '../team/team-conversations';
import { useTeamMembers } from '../team/use-team-members';

export function CompanySettingsPage({
  services,
  onOpenDepartment,
}: {
  services: DesktopApi;
  onOpenDepartment: (id: string) => void;
}) {
  const { t } = useTranslation('shell');
  const { company, failed } = useTeamCompany();
  const { members, candidates, emptyLibrary, loadState, reload } = useTeamMembers(
    services,
    !!company,
    company?.memberIds,
  );
  const [picker, setPicker] = useState<'invite' | 'department' | null>(null);
  const otherMembers = members.filter((person) => person.id !== company?.assistantMemberId);
  return (
    <div className="settings-page">
      <div className="settings-page-content">
        {company === undefined ? (
          <TeamCompanyLoading failed={failed} />
        ) : (
          <TeamCompanyForm
            key={company ? 'edit' : 'create'}
            inSettings
            profile={company}
            assistantChoices={{ members, loadState }}
            onSave={(draft) => saveCompanyProfile(draft, !company)}
          />
        )}
        {company && (
          <section className="team-company-members" aria-label={t('chat.team.companyMembers')}>
            <header>
              <h2 className="settings-profile-list-heading">{t('chat.team.companyMembers')}</h2>
              <Button type="button" size="sm" variant="outline" onClick={() => setPicker('invite')}>
                <UserRoundPlus aria-hidden="true" />
                {t('chat.team.inviteEmployees')}
              </Button>
            </header>
            {loadState === 'failed' ? (
              <Button type="button" variant="outline" onClick={reload}>
                {t('chat.team.retry')}
              </Button>
            ) : loadState === 'loading' ? (
              <p role="status">{t('chat.team.loading')}</p>
            ) : otherMembers.length ? (
              <ul>
                {otherMembers.map((person) => (
                  <li key={person.id}>
                    <TeamAvatar people={[person]} />
                    <span>{person.name}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t(members.length ? 'chat.team.noOtherMembers' : 'chat.team.noMembers')}</p>
            )}
          </section>
        )}
        {company && (
          <section className="team-company-members" aria-label={t('chat.team.departments')}>
            <header>
              <h2 className="settings-profile-list-heading">{t('chat.team.departments')}</h2>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPicker('department')}
              >
                <Plus aria-hidden="true" />
                {t('chat.team.createDepartment')}
              </Button>
            </header>
            {company.departments.length ? (
              <ul>
                {company.departments.map((department) => (
                  <li key={department.id}>
                    <button
                      type="button"
                      className="team-department-link"
                      onClick={() => onOpenDepartment(department.id)}
                    >
                      <TeamAvatar
                        group
                        people={members.filter((person) =>
                          department.memberIds.includes(person.id),
                        )}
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
            ) : (
              <p>{t('chat.team.noDepartments')}</p>
            )}
          </section>
        )}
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
    </div>
  );
}
