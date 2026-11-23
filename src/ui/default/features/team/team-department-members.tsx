import { useRef, useState } from 'react';
import { Plus, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import {
  addDepartmentMembers,
  removeDepartmentMember,
  type TeamDepartment,
} from './team-company-store';
import { TeamAvatar, TeamPicker, type TeamPerson } from './team-conversations';

export function TeamDepartmentMembers({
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
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);

  async function remove(memberId: string) {
    setRemoving(true);
    setRemoveFailed(false);
    try {
      await removeDepartmentMember(department.id, memberId);
      if (document.activeElement === document.body) addButton.current?.focus();
    } catch {
      setRemoveFailed(true);
    } finally {
      setRemoving(false);
    }
  }

  if (loadState === 'failed')
    return (
      <Button variant="outline" size="sm" onClick={onRetry}>
        {t('chat.team.retry')}
      </Button>
    );
  if (loadState === 'loading') return <p role="status">{t('chat.team.loading')}</p>;
  return (
    <>
      {department.memberIds.length ? (
        <ul className="team-department-roster">
          {department.memberIds.map((id) => {
            const person = companyMembers.find((member) => member.id === id);
            const name = person?.name ?? t('chat.team.unavailableMember');
            return (
              <li key={id}>
                {person ? (
                  <TeamAvatar people={[person]} />
                ) : (
                  <span className="team-avatar" aria-hidden="true">
                    <UserRound size={18} />
                  </span>
                )}
                <span className="team-roster-name">{name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="team-roster-remove"
                  aria-label={t('chat.team.removeNamedDepartmentMember', { name })}
                  disabled={removing}
                  onClick={() => void remove(id)}
                >
                  {t('chat.team.removeDepartmentMember')}
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="team-roster-empty">{t('chat.team.emptyDepartment')}</p>
      )}
      {removeFailed && (
        <p className="team-company-error" role="alert">
          {t('chat.team.departmentRemoveError')}
        </p>
      )}
      <button
        ref={addButton}
        type="button"
        className="team-roster-add"
        onClick={() => setAdding(true)}
      >
        <span aria-hidden="true">
          <Plus size={16} />
        </span>
        {t('chat.team.addDepartmentMembers')}
      </button>
      {adding && (
        <TeamPicker
          purpose="addMembers"
          people={companyMembers.filter((member) => !department.memberIds.includes(member.id))}
          loadState={loadState}
          onRetry={onRetry}
          onClose={() => setAdding(false)}
          onRestoreFocus={() => addButton.current?.focus()}
          onStart={async (selection) => {
            await addDepartmentMembers(
              department.id,
              selection.map((member) => member.id),
            );
            setAdding(false);
          }}
        />
      )}
    </>
  );
}
