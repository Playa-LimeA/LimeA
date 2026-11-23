import { useState } from 'react';
import { UserRoundPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { Button } from '../../components/ui/button';
import { TeamCompanyForm, TeamCompanyLoading } from '../team/team-company-form';
import { inviteToCompany, saveCompanyProfile, useTeamCompany } from '../team/team-company-store';
import { TeamAvatar, TeamPicker } from '../team/team-conversations';
import { useTeamMembers } from '../team/use-team-members';

export function CompanySettingsPage({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  const { company, failed } = useTeamCompany();
  const { members, candidates, emptyLibrary, loadState, reload } = useTeamMembers(
    services,
    !!company,
    company?.memberIds,
  );
  const [inviting, setInviting] = useState(false);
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
              <Button type="button" size="sm" variant="outline" onClick={() => setInviting(true)}>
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
        {inviting && (
          <TeamPicker
            purpose="invite"
            people={candidates}
            emptyLibrary={emptyLibrary}
            loadState={loadState}
            onRetry={reload}
            onClose={() => setInviting(false)}
            onStart={async (selection) => {
              const ids = selection.map((person) => person.id);
              await inviteToCompany(ids);
              setInviting(false);
            }}
          />
        )}
      </div>
    </div>
  );
}
