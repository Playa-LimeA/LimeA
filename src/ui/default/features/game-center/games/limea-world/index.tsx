import { worldStyle } from './pack-styles';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BellRing,
  Check,
  ChevronsRight,
  LoaderCircle,
  X,
} from 'lucide-react';
import type { GamePageProps } from '../../game-registry';
import { isMonthEnd, monthNumber } from '../../../../../../shared/games/limea-world/calendar';
import { canAssign, canRest } from '../../../../../../shared/games/limea-world/staffing';
import { callsLeft } from '../../../../../../shared/games/limea-world/director';
import './world.css';
import { activityLabels, Chat } from './conversations';
import { staffingView } from './staffing';
import { Projects } from './proposals';
import { useComputer } from './internet/computer';
import { useAssetLibrary } from './internet/asset-library';
import { Setup } from './setup';
import { useWorld } from './client';
import { Brand, History, Ledger, Saves, money, useWords, callSummary } from './panels';
import { MarketBrief, MarketDesk } from './market-desk';
import { picture } from './pack';
import { workLabels } from './director';

const Office = lazy(() => import('./scene'));
const newsIcon = picture('icons/news.svg');
const homeIcon = picture('icons/home.svg');
const staffIcon = picture('icons/staff.svg');
const ideasIcon = picture('icons/ideas.svg');
const projectsIcon = picture('icons/projects.svg');
const marketIcon = picture('icons/market.svg');
const moneyIcon = picture('icons/money.svg');
const historyIcon = picture('icons/history.svg');
const savesIcon = picture('icons/saves.svg');
const cashIcon = picture('icons/cash.svg');

const menu = [
  ['staff', staffIcon, 'left'],
  ['ideas', ideasIcon, 'left'],
  ['projects', projectsIcon, 'left'],
  ['market', marketIcon, 'right'],
  ['money', moneyIcon, 'right'],
  ['history', historyIcon, 'right'],
  ['saves', savesIcon, 'bottom'],
] as const;
const failureLabels = {
  unavailable: 'replyUnavailable',
  request: 'replyRequestFailed',
  timeout: 'replyTimeout',
  format: 'replyInvalid',
} as const;
type Panel = Exclude<(typeof menu)[number][0], 'market'>;

function StaffNotice({
  roster,
  onSelect,
}: {
  roster: ReturnType<typeof staffingView>;
  onSelect: (id: string) => void;
}) {
  const t = useWords();
  if (!roster || roster.closed) return null;
  const team = roster.departments.flatMap((d) => d.team);
  const worker =
    team.filter((m) => m.raiseDue).sort((a, b) => a.raiseDue! - b.raiseDue!)[0] ??
    team.find((m) => m.leftDay && m.leftDay >= roster.day - 1) ??
    team.find((m) => m.leaving) ??
    team.find((m) => canRest(m) && !canAssign(m));
  if (!worker) return null;
  const message = worker.raiseDue
    ? t('officeRaise', { day: worker.raiseDue })
    : worker.leftDay
      ? t('officeLeft', { day: worker.leftDay })
      : worker.leaving
        ? t('officeLeaving')
        : t('staffTired');
  return (
    <button
      className="lw-glass lw-team-alert"
      data-staff-notice={worker.id}
      onClick={() => onSelect(worker.id)}
    >
      <BellRing aria-hidden size={19} />
      <span>
        <b>{worker.name || t(worker.role)}</b>
        <small>{message}</small>
      </span>
      <ArrowRight aria-hidden size={15} />
    </button>
  );
}

export default function WorldPage(props: GamePageProps & { managePack: () => void }) {
  const t = useWords();
  const client = useWorld(props);
  const { world: w, loading, busy, error, act } = client;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [initialWorker, setInitialWorker] = useState<string>();
  const [selected, select] = useState<number | null>(null);
  // 从会话打开的详情沿用提案或项目页，保留原会话实例和未发送的草稿。
  const fromChat =
    panel === 'staff' && selected !== null ? w?.projects.find((p) => p.id === selected) : null;
  const section = fromChat ? (fromChat.status === 'idea' ? 'ideas' : 'projects') : panel;
  const computer = useComputer(w?.id);
  const { library, pictures } = useAssetLibrary(w?.posts);
  const [incoming, setIncoming] = useState<string>();
  const dock = useRef<HTMLElement>(null);
  const previousPanel = useRef<Panel | null>(null);
  const active = w?.projects.filter((p) => p.status === 'active') ?? [];
  const waiting = w?.projects.filter((p) => p.status === 'idea').length ?? 0;
  const released = w?.projects.filter((p) => p.status === 'sold' && p.due === w.day) ?? [];
  const task = w?.task;
  const roster = w && staffingView(w);
  const taskName = task && t(task.work ? workLabels[task.work] : task.role);
  function progress() {
    if (!task) return null;
    const current = { name: taskName, step: task.step, total: task.total };
    if (w?.status === 'active' && task.followupFrom)
      return t('chatFollowupProgress', { ...current, from: t(task.followupFrom) });
    if (w?.status === 'active' && task.activity)
      return t('chatActivityProgress', { ...current, activity: t(activityLabels[task.activity]) });
    return t('waiting', current);
  }
  const group =
    !task?.work || task.work === 'order' ? 'team' : task.work === 'build' ? 'site' : 'world';
  const required = task && !task.work ? Math.max(1, task.total - task.step + 1) : 1;
  const retryBlocked =
    w &&
    task?.failed &&
    (group === 'world' && !w.director?.model
      ? 'directorLocal'
      : callsLeft(w, w.calls, w.usage, group) < required
        ? required > 1
          ? 'directorMeetingLimit'
          : 'directorExhausted'
        : null);
  const open = (name: Panel, worker?: string) => {
    setInitialWorker(worker);
    select(null);
    setPanel(name);
  };
  const backToOffice = useCallback(() => {
    select(null);
    setPanel(null);
  }, []);
  useLayoutEffect(() => {
    if (!panel && previousPanel.current) {
      dock.current
        ?.querySelector<HTMLButtonElement>(`[data-tool="${previousPanel.current}"]`)
        ?.focus();
    }
    previousPanel.current = panel;
  }, [panel]);
  useEffect(() => {
    if (!panel) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.isComposing || e.keyCode === 229) {
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        if (selected !== null) select(null);
        else backToOffice();
      }
    };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [panel, selected, backToOffice]);
  useEffect(() => {
    backToOffice();
    setIncoming(undefined);
  }, [w?.id, backToOffice]);

  return (
    <div
      className="lw"
      style={worldStyle}
      data-day={w?.day}
      data-page={w ? (section ?? 'office') : 'start'}
    >
      {w && (
        <div className="lw-viewport" hidden={!!panel}>
          <Suspense fallback={null}>
            <Office open={open} day={w.day} />
          </Suspense>
          <div className="lw-fade" />
        </div>
      )}
      {loading ? (
        <div className="lw-start" role="status">
          {t('loading')}
        </div>
      ) : !w ? (
        <Setup client={client} managePack={props.managePack} />
      ) : (
        <>
          {!panel && (
            <>
              <header className="lw-top">
                <button
                  onClick={() =>
                    open(
                      w.closed || w.market
                        ? 'money'
                        : released.length || (!waiting && active.length)
                          ? 'projects'
                          : 'ideas',
                    )
                  }
                  className="lw-glass lw-company"
                  data-action={w.market && 'market-brief'}
                >
                  <Brand name={w.company} />
                  <div>
                    <b>{w.company}</b>
                    <small>
                      {w.market ? (
                        <MarketBrief market={w.market} day={w.day} />
                      ) : w.closed ? (
                        t('finish')
                      ) : released.length ? (
                        t('sales') + ' ' + money(released.reduce((n, p) => n + p.revenue, 0))
                      ) : (
                        t('report', { ideas: waiting, active: active.length })
                      )}
                    </small>
                  </div>
                  <ArrowRight size={15} />
                </button>
                {!task && (
                  <StaffNotice roster={roster} onSelect={(worker) => open('staff', worker)} />
                )}
                <button
                  className="lw-glass lw-ticker"
                  onClick={() =>
                    computer.open({
                      site: w.posts.at(-1)?.channel ?? 'forum',
                      article: 'live-' + (w.posts.length - 1),
                    })
                  }
                >
                  <img src={newsIcon} alt="" width="22" />
                  <span>{w.posts.at(-1)?.title ?? w.posts.at(-1)?.text}</span>
                </button>
              </header>
              <nav className="lw-dock" aria-label={t('controls')} ref={dock}>
                <button className="lw-cash lw-glass" onClick={() => open('money')}>
                  <img src={cashIcon} alt="" draggable={false} />
                  <span>
                    {money(w.cash - (w.market?.held ?? 0))}
                    <small>
                      {t('followers')} · {w.followers.toLocaleString()}
                    </small>
                  </span>
                </button>
                <div className="lw-tools">
                  {menu.map(([name, icon, side]) => (
                    <button
                      key={name}
                      data-tool={name}
                      data-side={side}
                      data-running={name === 'market' && computer.isOpen ? true : undefined}
                      title={t(name)}
                      onClick={() => (name === 'market' ? computer.open() : open(name))}
                    >
                      <img src={icon} alt="" draggable={false} />
                      <span>{t(name)}</span>
                      {name === 'ideas' && waiting > 0 && <i>{waiting}</i>}
                      {name === 'projects' && active.length > 0 && <i>{active.length}</i>}
                    </button>
                  ))}
                </div>
                <button
                  data-action="advance"
                  className="lw-clock"
                  disabled={busy || !!task}
                  onClick={() => (w.closed ? open('money') : void act({ kind: 'advance' }))}
                >
                  <div>
                    <small>
                      {w.market
                        ? t('month', { m: monthNumber(w.day), n: w.day })
                        : t('day', { n: w.day })}
                    </small>
                    <b>
                      {t(
                        w.closed
                          ? w.market?.months?.length
                            ? 'review'
                            : 'finish'
                          : w.market && isMonthEnd(w.day)
                            ? 'marketClose'
                            : 'next',
                      )}
                    </b>
                  </div>
                  <span>{w.closed ? <Check size={21} /> : <ChevronsRight size={23} />}</span>
                </button>
              </nav>
            </>
          )}
          {section && (
            <section key={panel} className="lw-page" aria-label={t(section)} data-section={section}>
              <div className="lw-heading">
                <button
                  onClick={selected === null ? backToOffice : () => select(null)}
                  data-action={fromChat ? 'chat' : selected === null ? 'office' : 'list'}
                >
                  {selected === null ? (
                    <img src={homeIcon} alt="" width="20" />
                  ) : (
                    <ArrowLeft size={17} />
                  )}
                  {t(fromChat ? 'backChat' : selected === null ? 'home' : 'backList')}
                </button>
                <h2>
                  <img src={menu.find(([id]) => id === section)?.[1]} alt="" width="32" />
                  {t(section)}
                </h2>
                <div className="lw-identity">
                  <Brand name={w.company} />
                  <div>
                    <b>{w.company}</b>
                    <small>
                      {w.director?.model || w.calls || w.people.some((p) => p.characterId)
                        ? callSummary(t, w)
                        : t('emptyCard')}
                    </small>
                  </div>
                </div>
              </div>
              <div className="lw-scroll">
                {panel === 'staff' && (
                  <Chat
                    initialWorker={initialWorker}
                    assets={library.items}
                    pictures={pictures}
                    incoming={incoming}
                    received={() => setIncoming(undefined)}
                    pickAsset={() => computer.open('assets')}
                    client={client}
                    w={w}
                    selected={fromChat?.id ?? null}
                    onSelect={select}
                    openPost={(index) => {
                      const post = w.posts[index];
                      if (post) computer.open({ site: post.channel, article: 'live-' + index });
                    }}
                  />
                )}
                {(section === 'projects' || section === 'ideas') && (
                  <Projects
                    selected={selected}
                    onSelect={select}
                    client={client}
                    w={w}
                    ideas={section === 'ideas'}
                  />
                )}
                {panel === 'money' &&
                  (w.market ? (
                    <MarketDesk key={w.id} client={client} w={w} market={w.market} />
                  ) : (
                    <Ledger client={client} w={w} />
                  ))}
                {panel === 'history' && <History client={client} w={w} />}
                {panel === 'saves' && <Saves client={client} />}
              </div>
            </section>
          )}
          {computer.isOpen &&
            computer.desktop(
              {
                company: w.company,
                posts: w.posts,
                pictures,
                followers: w.followers,
                heat: w.heat,
                rivals: w.rivals,
                day: w.day,
              },
              w.projects
                .filter((p) => p.status === 'active' || p.status === 'sold')
                .map((project) => ({
                  project,
                  author: w.people.find((a) => a.role === project.author)?.name,
                })),
              library,
              w.closed || task || busy
                ? undefined
                : (item) => {
                    setIncoming(item.id);
                    open('staff');
                  },
              w.commerce && w.market
                ? {
                    w: {
                      company: w.company,
                      day: w.day,
                      cash: w.cash,
                      closed: w.closed,
                      projects: w.projects,
                      followers: w.followers,
                      market: w.market,
                      commerce: w.commerce,
                    },
                    act,
                    roster,
                    disabled: w.closed || !!task || busy,
                  }
                : undefined,
            )}
          {task && (
            <div
              className="lw-notice lw-glass"
              role="status"
              data-director-failed={task.failed || undefined}
            >
              {!task.failed && <LoaderCircle size={18} className="lw-spin" />}
              <span>
                {task.failed
                  ? retryBlocked
                    ? t(retryBlocked, { n: required })
                    : t(task.failure ? failureLabels[task.failure] : 'failed', { name: taskName })
                  : progress()}
              </span>
              {task.failed && (
                <>
                  {panel !== 'history' && (
                    <button
                      data-director-settings=""
                      disabled={busy}
                      onClick={() => open('history')}
                    >
                      {t('directorSettings')}
                    </button>
                  )}
                  <button
                    disabled={busy || !!retryBlocked}
                    onClick={() => void act({ kind: 'retry' })}
                  >
                    {t('try')}
                  </button>
                  <button disabled={busy} onClick={() => void act({ kind: 'local' })}>
                    {t('fallback')}
                  </button>
                </>
              )}
              <button disabled={busy} onClick={() => void act({ kind: 'cancel' })}>
                {t('cancel')}
              </button>
            </div>
          )}
        </>
      )}
      {(error || computer.failed) && (
        <div role="alert" className="lw-notice lw-glass">
          <span>{t(error ? 'error' : 'computerError')}</span>
          <button aria-label={t('close')} onClick={error ? client.dismiss : computer.dismiss}>
            <X size={17} />
          </button>
        </div>
      )}
    </div>
  );
}
