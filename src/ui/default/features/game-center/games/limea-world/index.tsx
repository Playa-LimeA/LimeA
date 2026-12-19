import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronsRight, Globe2, LoaderCircle, X } from 'lucide-react';
import type { GamePageProps } from '../../game-registry';
import { callBudget } from '../../../../../../shared/games/limea-world/world';
import './world.css';
import { Chat } from './conversations';
import { Projects } from './proposals';
import { useComputer } from './internet/computer';
import { Office } from './scene';
import { useWorld } from './client';
import { Brand, History, Ledger, Saves, Setup, money, useWords } from './panels';
import assistantIcon from './icons/assistant.png?url';
import staffIcon from './icons/staff.png?url';
import ideasIcon from './icons/ideas.png?url';
import projectsIcon from './icons/projects.png?url';
import marketIcon from './icons/market.png?url';
import moneyIcon from './icons/money.png?url';
import historyIcon from './icons/history.png?url';
import savesIcon from './icons/saves.png?url';
import cashIcon from './icons/cash.png?url';

const menu = [
  ['assistant', assistantIcon, 'left'],
  ['staff', staffIcon, 'left'],
  ['ideas', ideasIcon, 'left'],
  ['projects', projectsIcon, 'left'],
  ['market', marketIcon, 'right'],
  ['money', moneyIcon, 'right'],
  ['history', historyIcon, 'right'],
  ['saves', savesIcon, 'bottom'],
] as const;
type Panel = Exclude<(typeof menu)[number][0], 'market'>;

export default function WorldPage(props: GamePageProps) {
  const t = useWords();
  const client = useWorld(props);
  const { world: w, loading, busy, error, act } = client;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [selected, select] = useState<number | null>(null);
  const computer = useComputer(w?.id);
  const dock = useRef<HTMLElement>(null);
  const active = w?.projects.filter((p) => p.status === 'active') ?? [];
  const waiting = w?.projects.filter((p) => p.status === 'idea').length ?? 0;
  const released = w?.projects.filter((p) => p.status === 'sold' && p.due === w.day) ?? [];
  const task = w?.task;
  const open = (name: Panel) => {
    select(null);
    setPanel((prev) => (prev === name ? null : name));
  };
  const backToOffice = useCallback(() => {
    select(null);
    setPanel(null);
    dock.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
  }, []);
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
    select(null);
    setPanel(w?.closed ? 'money' : null);
  }, [w?.id, w?.closed]);

  return (
    <div className="lw" data-day={w?.day} data-page={w && panel ? panel : 'office'}>
      <div className="lw-viewport" hidden={!!w && !!panel}>
        <Office
          open={(id) => {
            if (w) open(id);
          }}
          day={w?.day ?? 1}
        />
        <div className="lw-fade" />
      </div>
      {loading ? (
        <div className="lw-start lw-glass">{t('loading')}</div>
      ) : !w ? (
        <Setup client={client} />
      ) : (
        <>
          {!panel && (
            <>
              <header className="lw-top">
                <button
                  onClick={() =>
                    open(
                      w.closed
                        ? 'money'
                        : released.length || (!waiting && active.length)
                          ? 'projects'
                          : 'ideas',
                    )
                  }
                  className="lw-glass lw-company"
                >
                  <Brand name={w.company} />
                  <div>
                    <b>{w.company}</b>
                    <small>
                      {w.closed
                        ? t('finish')
                        : released.length
                          ? t('sales') + ' ' + money(released.reduce((n, p) => n + p.revenue, 0))
                          : t('report', { ideas: waiting, active: active.length })}
                    </small>
                  </div>
                  <ArrowRight size={15} />
                </button>
                <button
                  className="lw-glass lw-ticker"
                  onClick={() =>
                    computer.open({
                      site: w.posts.at(-1)?.channel ?? 'forum',
                      article: 'live-' + (w.posts.length - 1),
                    })
                  }
                >
                  <Globe2 size={16} />
                  <span>{w.posts.at(-1)?.text}</span>
                </button>
              </header>
            </>
          )}
          {panel && (
            <section key={panel} className="lw-page" aria-label={t(panel)} data-section={panel}>
              <div className="lw-heading">
                <button
                  onClick={selected === null ? backToOffice : () => select(null)}
                  data-action={selected === null ? 'office' : 'list'}
                >
                  <ArrowLeft size={17} />
                  {t(selected === null ? 'home' : 'backList')}
                </button>
                <h2>{t(panel)}</h2>
                <div className="lw-identity">
                  <Brand name={w.company} />
                  <div>
                    <b>{w.company}</b>
                    <small>
                      {w.people.some((p) => p.characterId)
                        ? t('calls', { n: w.calls })
                        : t('emptyCard')}
                    </small>
                  </div>
                </div>
              </div>
              <div className="lw-scroll">
                {(panel === 'assistant' || panel === 'staff') && (
                  <Chat client={client} w={w} assistant={panel === 'assistant'} />
                )}
                {(panel === 'projects' || panel === 'ideas') && (
                  <Projects
                    selected={selected}
                    onSelect={select}
                    client={client}
                    w={w}
                    ideas={panel === 'ideas'}
                  />
                )}
                {panel === 'money' && <Ledger client={client} w={w} />}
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
            )}
          <nav className="lw-dock" aria-label={t('controls')} ref={dock}>
            <button className="lw-cash lw-glass" onClick={() => open('money')}>
              <img src={cashIcon} alt="" draggable={false} />
              <span>
                {money(w.cash)}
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
                  aria-pressed={name === 'market' ? undefined : panel === name}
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
              onClick={() => {
                if (w.closed) {
                  select(null);
                  setPanel('money');
                } else void act({ kind: 'advance' });
              }}
            >
              <div>
                <small>{t('month', { n: w.day })}</small>
                <b>{t(w.closed ? 'finish' : 'next')}</b>
              </div>
              <span>{w.closed ? <Check size={21} /> : <ChevronsRight size={23} />}</span>
            </button>
          </nav>
          {task && (
            <div className="lw-notice lw-glass" role="status">
              {!task.failed && <LoaderCircle size={18} className="lw-spin" />}
              <span>
                {task.failed
                  ? w.calls >= callBudget
                    ? t('exhausted')
                    : t('failed', { name: t(task.role) })
                  : t('waiting', { name: t(task.role), step: task.step, total: task.total })}
              </span>
              {task.failed && (
                <>
                  <button
                    disabled={busy || w.calls >= callBudget}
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
