import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Check, ChevronRight, CircleCheck, CircleX } from 'lucide-react';
import {
  approvalProblem,
  projectSchedule,
  canPropose,
  channels,
  type Channel,
  type Project,
  type World,
} from '../../../../../../shared/games/limea-world/world';
import { departmentStaff } from '../../../../../../shared/games/limea-world/staffing';
import { Brand, money, useWords, type Props } from './panels';
import { BriefMarkdown } from './brief-markdown';
import './proposals.css';
import { picture } from './pack';

const book = picture('icons/history.svg');

type ProjectsProps = Props & {
  ideas: boolean;
  selected: number | null;
  onSelect: (id: number | null) => void;
};

function ProjectStatus({ p, closed }: { p: Project; closed: boolean }) {
  const t = useWords();
  const state = p.status === 'idea' && closed ? 'expiredIdea' : p.status;
  return (
    <span className="lw-proposal-state" data-state={state}>
      {t(state)}
    </span>
  );
}

export function ProposalCard({
  p,
  closed,
  revision,
  approval,
  rejection,
  onSelect,
}: {
  p: Project | undefined;
  closed: boolean;
  revision?: World['messages'][number]['proposalRevision'];
  approval?: World['messages'][number]['proposalApproval'];
  rejection?: World['messages'][number]['proposalRejection'];
  onSelect: (id: number, trigger: HTMLButtonElement) => void;
}) {
  const t = useWords();
  if (!p) return null;
  const open = (event: MouseEvent<HTMLButtonElement>) => onSelect(p.id, event.currentTarget);
  if (approval) {
    return (
      <button className="lw-chat-receipt" data-chat-approval={p.id} onClick={open}>
        <CircleCheck size={17} aria-hidden />
        <span>
          <strong>{t('chatProposalApproved', { title: p.title })}</strong>
          <small>
            {t('chatCharged', { cost: money(approval.cost) })} · {t('due', { n: approval.due })}
          </small>
        </span>
        <ChevronRight size={14} aria-hidden />
      </button>
    );
  }
  if (rejection) {
    return (
      <button className="lw-chat-receipt" data-chat-rejection={p.id} onClick={open}>
        <CircleX size={15} aria-hidden />
        <span>{t('chatProposalRejected', { title: p.title })}</span>
        <ChevronRight size={14} aria-hidden />
      </button>
    );
  }
  if (revision) {
    return (
      <button className="lw-chat-receipt" data-chat-revision={p.id} onClick={open}>
        <Check size={15} aria-hidden />
        <span>
          {t('chatProposalUpdated', { title: p.title })}
          {revision.previousCost !== revision.cost && (
            <>
              {' '}
              · {t('budget')} {money(revision.previousCost)} → {money(revision.cost)}
            </>
          )}
        </span>
        <ChevronRight size={14} aria-hidden />
      </button>
    );
  }
  return (
    <button className="lw-chat-proposal" data-chat-proposal={p.id} onClick={open}>
      <Brand name={p.title} />
      <span>
        <strong>{p.title}</strong>
        <small>
          {t('budget')} {money(p.cost)} · {t('days', { n: p.days })}
        </small>
      </span>
      <ProjectStatus p={p} closed={closed} />
      <ChevronRight size={16} aria-hidden />
    </button>
  );
}

export function Projects({ w, client, ideas, selected, onSelect }: ProjectsProps) {
  const t = useWords();
  const projects = w.projects.filter((p) => (p.status === 'idea') === ideas).reverse();
  const current = projects.find((p) => p.id === selected);
  const accepting = canPropose(w.projects);
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (previous.current !== null && selected === null) {
      const row = list.current?.querySelector<HTMLButtonElement>(
        '[data-project-id="' + previous.current + '"]',
      );
      row?.focus();
    }
    previous.current = selected;
  }, [selected]);

  if (current) {
    return (
      <Summary
        key={current.id}
        p={current}
        client={client}
        w={w}
        onDecided={() => onSelect(null)}
      />
    );
  }

  return (
    <div className="lw-proposal-list" ref={list}>
      {projects.length ? (
        <>
          <div className="lw-proposal-row lw-proposal-labels">
            <span>{t(ideas ? 'proposalName' : 'projectName')}</span>
            <span>{t('proposedBy')}</span>
            <span>{t('budget')}</span>
            <span>{t('projectDuration')}</span>
            <span>{t('projectState')}</span>
          </div>
          {projects.map((p) => (
            <button
              key={p.id}
              className="lw-proposal-row"
              data-project-id={p.id}
              onClick={() => onSelect(p.id)}
            >
              <span className="lw-proposal-title">
                <Brand name={p.title} />
                <strong>{p.title}</strong>
              </span>
              <span>{w.people.find((a) => a.role === p.author)?.name || t(p.author)}</span>
              <span>{money(p.cost)}</span>
              <span>{t('projectDays', { n: p.days })}</span>
              <ProjectStatus p={p} closed={w.closed} />
              <ChevronRight size={16} />
            </button>
          ))}
          {ideas && !w.closed && accepting && projects.some((p) => p.id <= 2) && (
            <small className="lw-proposal-note">{t('localHint')}</small>
          )}
        </>
      ) : (
        <p className="lw-proposal-empty">
          {t(
            !ideas
              ? 'noProjects'
              : w.closed
                ? 'ideasClosed'
                : accepting
                  ? 'noIdeas'
                  : 'proposalLimit',
          )}
        </p>
      )}
    </div>
  );
}

function Summary({ w, client, p, onDecided }: Props & { p: Project; onDecided: () => void }) {
  const t = useWords();
  const [selectedChannel, setChannel] = useState<Channel | null>(null);
  const [brief, setBrief] = useState('');
  const [edit, setEdit] = useState(false);
  const [workers, setWorkers] = useState(1);
  const detail = useRef<HTMLElement>(null);
  const channel = selectedChannel ?? p.channel;
  const author = w.people.find((a) => a.role === p.author)?.name;
  const deciding = p.status === 'idea' && !w.closed;
  const disabled = client.busy || !!w.task || w.closed;
  const team = departmentStaff(w, p.author);
  const available = team.filter((member) => !member.assignment);
  const count = w.staffing ? Math.min(workers, available.length || 1) : undefined;
  const schedule = projectSchedule(w, p, count);
  const problem = approvalProblem(w, p, count);
  const due = deciding && (!problem || schedule.workerIds.length > 0) ? schedule.due : p.due;
  useLayoutEffect(() => {
    detail.current?.focus({ preventScroll: true });
    detail.current?.scrollIntoView({ block: 'start' });
  }, []);
  async function decide(kind: 'approve' | 'reject') {
    const ok = await client.act(
      kind === 'approve'
        ? { kind, project: p.id, channel, ...(count && { workers: count }) }
        : { kind, project: p.id },
    );
    if (ok) onDecided();
  }
  async function revise() {
    const ok = await client.act({ kind: 'revise', project: p.id, brief: brief.trim() });
    if (ok) {
      setEdit(false);
      setBrief('');
      setChannel(null);
    }
  }

  return (
    <article
      className="lw-proposal-detail"
      ref={detail}
      data-project-detail={p.id}
      tabIndex={-1}
      aria-label={p.title}
    >
      <ProjectSheet
        p={p}
        author={author}
        day={w.day}
        closed={w.closed}
        due={due}
        days={deciding ? schedule.days : p.days}
        afterFunding={deciding && !problem ? w.cash - (w.market?.held ?? 0) - p.cost : undefined}
      >
        {deciding && w.staffing && (
          <div className="lw-proposal-workers">
            <label>
              {t('staffAssign')}
              <select
                data-project-workers=""
                disabled={disabled || edit || !available.length}
                value={available.length ? count : 0}
                onChange={(event) => setWorkers(Number(event.target.value))}
              >
                {!available.length && <option value="0">{t('staffNone')}</option>}
                {available.map((member, index) => (
                  <option key={member.id} value={index + 1}>
                    {t('staffCount', { n: index + 1 })}
                  </option>
                ))}
              </select>
            </label>
            {!!available.length && (
              <span>
                {available
                  .slice(0, count)
                  .map((member) => member.name || t(member.role))
                  .join(' · ')}
              </span>
            )}
            <small>
              {t(available.length ? 'staffDurationHint' : 'staffBusyHint', { days: p.days })}
            </small>
          </div>
        )}
        {deciding && (
          <div className="lw-proposal-channels" role="group" aria-label={t('publish')}>
            <span>{t('publish')}</span>
            {channels.map((c) => (
              <button
                key={c}
                data-channel={c}
                aria-pressed={channel === c}
                disabled={disabled || edit}
                onClick={() => setChannel(c)}
              >
                {channel === c && <Check size={14} />}
                {t(c)} <small>{t('channelScore', { n: w.heat[c] })}</small>
              </button>
            ))}
          </div>
        )}
        {deciding && (
          <footer>
            {edit ? (
              <>
                <textarea
                  aria-label={t('revise')}
                  placeholder={t('brief')}
                  maxLength={140}
                  value={brief}
                  rows={2}
                  autoFocus
                  disabled={disabled}
                  onChange={(e) => setBrief(e.target.value)}
                />
                <button
                  data-action="cancel-revision"
                  disabled={disabled}
                  onClick={() => setEdit(false)}
                >
                  {t('cancel')}
                </button>
                <button
                  className="lw-proposal-primary"
                  data-action="submit-revision"
                  disabled={disabled || !brief.trim()}
                  onClick={() => void revise()}
                >
                  {t('send')}
                </button>
              </>
            ) : (
              <>
                {problem && (
                  <span role="status">
                    {t(problem === 'occupied' && w.staffing ? 'staffNone' : problem)}
                  </span>
                )}
                <button
                  data-action="reject"
                  disabled={disabled}
                  onClick={() => void decide('reject')}
                >
                  {t('reject')}
                </button>
                <button data-action="revise" disabled={disabled} onClick={() => setEdit(true)}>
                  {t('revise')}
                </button>
                <button
                  className="lw-proposal-primary"
                  disabled={disabled || !!problem}
                  data-action="approve"
                  onClick={() => void decide('approve')}
                >
                  {t('approve')}
                </button>
              </>
            )}
          </footer>
        )}
      </ProjectSheet>
    </article>
  );
}

/** 审批页和电脑里的只读项目档案共用同一份简报、工期和结算数据。 */
export function ProjectSheet({
  p,
  author,
  day,
  closed = false,
  due = p.due,
  days = p.days,
  afterFunding,
  children,
}: {
  p: Project;
  author: string | undefined;
  day: number;
  closed?: boolean;
  due?: number;
  days?: number;
  afterFunding?: number | undefined;
  children?: ReactNode;
}) {
  const t = useWords();
  const deciding = p.status === 'idea' && !closed;
  const elapsed = day - (p.started ?? p.due - p.days);
  return (
    <div className="lw-proposal-main">
      <div className="lw-proposal-brief">
        <div className="lw-brief-file">
          <img src={book} width="21" alt="" />
          README.md
          <span>
            {t('check')} &nbsp; / &nbsp; {String(p.id).padStart(3, '0')}
          </span>
        </div>
        <header>
          <Brand name={p.title} />
          <div>
            <h1>{p.title}</h1>
            <small>
              {author && <>{author} · </>}
              {t(p.author)} · {t(p.kind === 'content' ? 'content' : 'tool')}
            </small>
          </div>
        </header>
        <BriefMarkdown description={p.description} readme={p.readme} />
      </div>
      <aside className="lw-proposal-side">
        <header>
          <h3>{t(deciding ? 'reviewProposal' : 'projectOverview')}</h3>
          <ProjectStatus p={p} closed={closed} />
        </header>
        <dl className="lw-proposal-facts">
          <dt>{t('budget')}</dt>
          <dd>
            <strong>{money(p.cost)}</strong>
          </dd>
          <dt>{t('projectDuration')}</dt>
          <dd data-project-duration="">{t('projectDays', { n: days })}</dd>
          {p.workerIds && p.workerIds.length > 0 && (
            <>
              <dt>{t('staffAssign')}</dt>
              <dd>{t('staffCount', { n: p.workerIds.length })}</dd>
            </>
          )}
          {p.price > 0 && (
            <>
              <dt>{t('projectPrice')}</dt>
              <dd>{money(p.price)}</dd>
            </>
          )}
          {!deciding && (
            <>
              <dt>{t('publish')}</dt>
              <dd>{t(p.channel)}</dd>
            </>
          )}
          {due > 0 && (
            <>
              <dt>{t('releaseDate')}</dt>
              <dd data-project-due="">{t('day', { n: due })}</dd>
            </>
          )}
          {afterFunding !== undefined && (
            <>
              <dt>{t('afterFunding')}</dt>
              <dd>{money(afterFunding)}</dd>
            </>
          )}
        </dl>
        {p.status === 'active' && (
          <div className="lw-project-progress">
            <span>{t('status')}</span>
            <span>
              {elapsed} / {t('projectDays', { n: p.days })}
            </span>
            <progress aria-label={t('status')} max={p.days} value={elapsed} />
          </div>
        )}
        {p.status === 'sold' && <LaunchResults p={p} />}
        {children}
      </aside>
    </div>
  );
}

function LaunchResults({ p }: { p: Project }) {
  const t = useWords();
  return (
    <>
      <h4>{t('releaseSummary')}</h4>
      <dl className="lw-proposal-facts" data-release-results="">
        <dt>{t('reach')}</dt>
        <dd>{p.reach.toLocaleString()}</dd>
        <dt>{t('followers')}</dt>
        <dd>+{p.followers.toLocaleString()}</dd>
        {p.kind === 'product' && (
          <>
            <dt>{t('orders')}</dt>
            <dd>{p.orders.toLocaleString()}</dd>
            <dt>{t('refunds')}</dt>
            <dd>{p.refunds.toLocaleString()}</dd>
          </>
        )}
        <dt>{t('sales')}</dt>
        <dd>{money(p.revenue)}</dd>
        <dt>{t('profit')}</dt>
        <dd className={p.revenue < p.cost ? 'lw-debit' : 'lw-credit'}>
          {money(p.revenue - p.cost)}
        </dd>
      </dl>
    </>
  );
}
