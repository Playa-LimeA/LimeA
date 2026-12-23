import { useState } from 'react';
import { CalendarCheck, Coffee, TrendingUp, UserRoundPlus } from 'lucide-react';
import {
  canAssign,
  canRaise,
  canRest,
  candidates,
  departments,
  departmentStaff,
  raiseAmount,
  type Department,
  type Worker,
} from '../../../../../../shared/games/limea-world/staffing';
import { monthEnd } from '../../../../../../shared/games/limea-world/calendar';
import {
  accruedWages,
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
    wageHold: !!w.market?.arrears,
    remainingDays: monthEnd(w.day) - w.day + 1,
    payroll: monthlyPayroll(w),
    accrued: accruedWages(w),
    departments: departments.map((role) => ({ role, team: departmentStaff(w, role) })),
  };
}
type StaffingView = NonNullable<ReturnType<typeof staffingView>>;
type Props = { roster: StaffingView; act: Client['act']; disabled: boolean };

function WorkerRow({ roster, worker, act, disabled }: Props & { worker: Worker }) {
  const t = useWords();
  const [preview, setPreview] = useState(false);
  const { id, role, ability, dailyWage, assignment, energy, daysWorked, raisedDay, raiseDue } =
    worker;
  const name = worker.name || t(role);
  const rest = !roster.closed && canRest(worker);
  const raise = !roster.closed && canRaise(worker);
  const increase = raiseAmount(dailyWage);
  const extra = increase * roster.remainingDays;
  return (
    <div data-worker={id} data-assignment={assignment?.kind}>
      <div>
        <b>{name}</b>
        <small>
          {worker.hiredDay ? t('staffWage', { amount: money(dailyWage) }) : t('staffLead')}
        </small>
        {raisedDay && <small>{t('staffRaised', { day: raisedDay })}</small>}
      </div>
      <div data-energy={id} data-low={energy < 30 || undefined}>
        <span>{t('staffEnergy', { n: energy })}</span>
        <i aria-hidden>
          <i style={{ width: energy + '%' }} />
        </i>
        <small>{t('staffAbility', { n: ability })}</small>
      </div>
      <div>
        {assignment ? (
          <>
            <b>{assignment.title}</b>
            <small>{t(workLabels[assignment.kind], { day: assignment.due })}</small>
          </>
        ) : roster.closed ? (
          <span>{t('staffMonthClosed')}</span>
        ) : worker.resting ? (
          <span className="lw-staff-open">
            <Coffee size={15} aria-hidden />
            {t('staffResting')}
          </span>
        ) : canAssign(worker) ? (
          <span className="lw-staff-open">
            <CalendarCheck size={15} aria-hidden />
            {t('staffAvailable')}
          </span>
        ) : (
          <b className="lw-staff-alert">{t('staffTired')}</b>
        )}
        <small>
          {worker.hiredDay && t('staffJoined', { day: worker.hiredDay }) + ' · '}
          {t('staffWorked', { n: daysWorked })}
        </small>
      </div>
      {(rest || raise) && (
        <div className="lw-staff-actions">
          {rest && (
            <button
              data-rest={id}
              disabled={disabled}
              aria-label={t('staffRestName', { name })}
              title={t('staffRestHint')}
              onClick={() => void act({ kind: 'rest', worker: id })}
            >
              <Coffee size={15} aria-hidden />
              {t('staffRest')}
            </button>
          )}
          {raise && (
            <button
              data-raise={id}
              disabled={disabled || roster.wageHold}
              aria-expanded={preview}
              aria-label={t('staffRaiseName', { name })}
              onClick={() => setPreview(!preview)}
            >
              <TrendingUp size={15} aria-hidden />
              {t('staffRaise')}
            </button>
          )}
        </div>
      )}
      {worker.leaving && (
        <b className="lw-staff-notice" data-leaving={id}>
          {t('staffLeaving')}
        </b>
      )}
      {raiseDue && raise && (
        <b className="lw-staff-notice" data-raise-due={id}>
          {t('staffRaiseDue', { name, day: raiseDue })}
        </b>
      )}
      {preview && raise && (
        <div className="lw-staff-confirm" data-raise-preview={id}>
          <div aria-live="polite">
            <b>
              {name} · {t('staffWage', { amount: money(dailyWage) })} →{' '}
              {money(dailyWage + increase)}
            </b>
            <small>
              {t('staffRaiseCost', { extra: money(extra), total: money(roster.payroll + extra) })}
            </small>
          </div>
          <div className="lw-staff-actions">
            <button data-cancel-raise={id} onClick={() => setPreview(false)}>
              {t('staffCancel')}
            </button>
            <button
              data-confirm-raise={id}
              className="lw-primary"
              disabled={disabled || roster.wageHold}
              onClick={() => void act({ kind: 'raise', worker: id })}
            >
              {t('staffConfirmRaise')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function DepartmentSheet({
  roster,
  role,
  team,
  act,
  disabled,
}: Props & { role: Department; team: ReturnType<typeof departmentStaff> }) {
  const t = useWords();
  const current = team.filter((member) => !member.leftDay);
  const open = current.filter(canAssign).length;
  const applicants = candidates.filter(
    (c) => c.role === role && !team.some((member) => member.id === c.id),
  );
  return (
    <section data-department={role}>
      <h3>
        <img src={icons[role]} width="30" alt="" />
        {t(titles[role])}
        <small>
          {t(roster.closed ? 'staffActive' : 'staffCapacity', { open, total: current.length })}
        </small>
      </h3>
      {current.map((worker) => (
        <WorkerRow
          key={worker.id + '-' + roster.day}
          roster={roster}
          worker={worker}
          act={act}
          disabled={disabled}
        />
      ))}
      {team.map(
        (worker) =>
          worker.leftDay && (
            <div key={worker.id} data-left={worker.id}>
              <b>{worker.name}</b>
              <span>{t('staffLeft', { day: worker.leftDay })}</span>
            </div>
          ),
      )}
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
                  {t('staffExtraWage', { amount: money(dailyWage * roster.remainingDays) })}
                </small>
              </div>
              <button
                disabled={disabled || roster.wageHold}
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
            {roster.wageHold && <strong className="lw-debit">{t('staffWageHold')}</strong>}
            <p>{t('staffTerms')}</p>
            <details>
              <summary>{t('staffRules')}</summary>
              <p>{t('staffPriority')}</p>
              <p>{t('staffEnergyRules')}</p>
              <p>{t('staffRaiseRules')}</p>
            </details>
          </>
        )}
      </div>
      {roster.departments.map((department) => (
        <DepartmentSheet key={department.role} {...props} {...department} />
      ))}
    </div>
  );
}
