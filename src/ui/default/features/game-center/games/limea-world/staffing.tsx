import { CalendarCheck, UserRoundPlus } from 'lucide-react';
import {
  candidates,
  departments,
  departmentStaff,
  type Department,
} from '../../../../../../shared/games/limea-world/staffing';
import {
  accruedWages,
  lastDay,
  monthlyPayroll,
  type World,
} from '../../../../../../shared/games/limea-world/world';
import type { Client } from './client';
import { money, useWords } from './panels';
import { picture } from './pack';
import './staffing.css';

const titles = {
  product: 'staffProduct',
  studio: 'staffStudio',
  growth: 'staffGrowth',
} as const;
const icons = {
  product: picture('icons/qwen.svg'),
  studio: picture('icons/gpt.svg'),
  growth: picture('icons/claude.svg'),
};
const workLabels = {
  bid: 'staffBid',
  contract: 'staffContract',
  project: 'staffProject',
} as const;

// 只供团队页和人才网经营页使用。不要将公司内部排期混入公开站点与搜索。
export function staffingView(w: World) {
  if (!w.staffing) return;
  return {
    day: w.day,
    closed: w.closed,
    payroll: monthlyPayroll(w),
    accrued: accruedWages(w),
    departments: departments.map((role) => ({ role, team: departmentStaff(w, role) })),
  };
}
type StaffingView = NonNullable<ReturnType<typeof staffingView>>;
type Props = { roster: StaffingView; act: Client['act']; disabled: boolean };

function DepartmentSheet({
  roster,
  role,
  team,
  act,
  disabled,
}: Props & { role: Department; team: ReturnType<typeof departmentStaff> }) {
  const t = useWords();
  const open = team.filter((member) => !member.assignment).length;
  const applicants = candidates.filter(
    (c) => c.role === role && !team.some((member) => member.id === c.id),
  );
  return (
    <section data-department={role}>
      <h3>
        <img src={icons[role]} width="30" alt="" />
        {t(titles[role])}
        <small>{t('staffCapacity', { open, total: team.length })}</small>
      </h3>
      {team.map(({ id, name, ability, hiredDay, assignment, dailyWage }) => (
        <div key={id} data-worker={id} data-assignment={assignment?.kind}>
          <div>
            <b>{name || t(role)}</b>
            <small>{hiredDay ? t('staffJoined', { day: hiredDay }) : t('staffLead')}</small>
          </div>
          <div>
            <span>{t('staffAbility', { n: ability })}</span>
            {hiredDay && <small>{t('staffWage', { amount: money(dailyWage) })}</small>}
          </div>
          {assignment ? (
            <div>
              <b>{assignment.title}</b>
              <small>{t(workLabels[assignment.kind], { day: assignment.due })}</small>
            </div>
          ) : (
            <span className="lw-staff-open">
              <CalendarCheck size={15} aria-hidden />
              {t('staffAvailable')}
            </span>
          )}
        </div>
      ))}
      {!roster.closed && applicants.length > 0 && (
        <div className="lw-applicants">
          <h4>{t('staffApplicants')}</h4>
          {applicants.map(({ id, name, ability, dailyWage }) => (
            <div key={id} data-candidate={id}>
              <div>
                <b>{name}</b>
                <small>{t('staffAbility', { n: ability })}</small>
              </div>
              <div>
                <span>{t('staffWage', { amount: money(dailyWage) })}</span>
                <small>
                  {t('staffExtraWage', { amount: money(dailyWage * (lastDay - roster.day + 1)) })}
                </small>
              </div>
              <button
                disabled={disabled}
                data-hire={id}
                aria-label={t('staffHireName', { name })}
                onClick={() => void act({ kind: 'hire', candidate: id })}
              >
                <UserRoundPlus size={15} aria-hidden />
                {t('staffHire')}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function StaffingDesk(props: Props) {
  const t = useWords();
  const { roster } = props;
  return (
    <div className="lw-staffing" data-staffing="">
      <div className="lw-staff-intro">
        <h2>{t('staffDesk')}</h2>
        <div className="lw-line">
          <strong>{t('staffTotal', { amount: money(roster.payroll) })}</strong>
          <span>{t('staffAccrued', { amount: money(roster.accrued) })}</span>
          <small>{t('day', { n: roster.day })}</small>
        </div>
        {!roster.closed && (
          <>
            <p>{t('staffTerms')}</p>
            <p>{t('staffPriority')}</p>
          </>
        )}
      </div>
      {roster.departments.map((department) => (
        <DepartmentSheet key={department.role} {...props} {...department} />
      ))}
    </div>
  );
}
