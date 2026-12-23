import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Check, ChevronRight } from 'lucide-react';
import {
  initialCash,
  overhead,
  staff,
  type Assignment,
  type Role,
  type WorldSummary,
  type WorldView,
} from '../../../../../../shared/games/limea-world/world';
import type { Client } from './client';
import type { GameModelSelection } from '../../../../../../shared/contracts/game-center';
import {
  DirectorDesk,
  WorldModelPicker,
  ModelSettings,
  parseCallLimit,
  CallLimitField,
} from './director';
import { picture, worldPackVersion } from './pack';

const wordmark = picture('icons/wordmark.svg');
const team = picture('meeting-team.webp');
const staffIcon = picture('icons/staff.svg');
const cashIcon = picture('icons/cash.svg');
const savesIcon = picture('icons/saves.svg');
const historyIcon = picture('icons/history.svg');

export const money = (n: number) =>
  new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    maximumFractionDigits: 0,
  }).format(n);
export function useWords() {
  return useTranslation('shell', { keyPrefix: 'gameCenter.world' }).t;
}
export function callSummary(t: ReturnType<typeof useWords>, w: WorldView) {
  return w.callLimit === 0
    ? t('callsPaused', { n: w.calls })
    : w.callLimit == null
      ? t('calls', { n: w.calls })
      : t('callsLimited', { n: w.calls, max: w.callLimit });
}

export function Brand({ name }: { name: string }) {
  const seed = Array.from(name).reduce((sum, s) => (Math.imul(sum, 31) + s.charCodeAt(0)) >>> 0, 0);
  const hue = seed % 360;
  const mark = (seed >>> 5) % 3;
  return (
    <svg className="lw-brand" width="38" height="38" viewBox="0 0 40 40" aria-hidden="true">
      <rect
        x="1.5"
        y="1.5"
        width="37"
        height="37"
        rx="12"
        stroke="#393359"
        strokeWidth="2.5"
        fill={`hsl(${hue}, 53%, 56%)`}
      />
      {mark === 0 ? (
        <>
          <path d="M8 26L18 9l5 8-8 13H8z" fill="#fff" />
          <path d="M18 30l7-11 7 11z" fill="#baffa9" />
          <circle cx="29" cy="11" r="3" fill="#ffd96a" />
        </>
      ) : mark === 1 ? (
        <>
          <circle cx="20" cy="20" r="12" fill="none" stroke="#fff" strokeWidth="4" />
          <path d="M6 25L34 15" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
          <circle cx="30" cy="16" r="5" fill="#ffcf60" />
        </>
      ) : (
        <>
          <path d="M9 28Q7 9 29 8Q30 30 9 28" fill="#fff" />
          <path d="M15 31Q20 22 32 23Q28 34 15 31" fill="#baffa9" />
        </>
      )}
    </svg>
  );
}
function needsPack(save: WorldSummary) {
  return save.packVersion !== undefined && save.packVersion !== worldPackVersion();
}

function SaveLabel({ save }: { save: WorldSummary }) {
  const t = useWords();
  return (
    <small>
      {t(save.market ? 'marketSave' : 'classicSave')}
      {needsPack(save) && <> · {t('marketNeedPack', { n: save.packVersion })}</>}
    </small>
  );
}

export function Setup({ client, managePack }: { client: Client; managePack: () => void }) {
  const t = useWords();
  const [company, setCompany] = useState<string>(t('defaultName'));
  const [picks, setPicks] = useState<Partial<Record<Role, Assignment>>>({});
  const [worldModel, setWorldModel] = useState<GameModelSelection | null>(null);
  const [budget, setBudget] = useState('');
  const callLimit = parseCallLimit(budget);
  const [expanded, setExpanded] = useState(false);
  const assignments = Object.values(picks).filter((a) => a?.characterId);
  const [archive, setArchive] = useState(false);
  const recent = client.saves[0];
  return (
    <section className="lw-start">
      <div className="lw-stack">
        {!archive && !expanded && (
          <div className="lw-cover">
            <img className="lw-wordmark" src={wordmark} alt="" draggable={false} />
            <img className="lw-group" src={team} alt="" draggable={false} />
          </div>
        )}
        <h2 className="lw-chapter">
          {archive || expanded ? (
            <img src={archive ? savesIcon : staffIcon} alt="" width="30" />
          ) : (
            <Brand name={company} />
          )}
          {t(archive ? 'saveList' : expanded ? 'roles' : 'first')}
        </h2>
        {archive ? (
          <>
            <Saves client={client} />
            <button onClick={() => setArchive(false)}>{t('goBack')}</button>
          </>
        ) : (
          <>
            {!expanded && (
              <>
                <p>{t('marketGoal')}</p>
                <label>
                  {t('newName')}
                  <input
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                    maxLength={24}
                  />
                </label>
                <button className="lw-between" onClick={() => setExpanded(true)}>
                  <img src={staffIcon} width="22" alt="" />
                  {t('choose')}
                  <small>
                    {assignments.length ? t('aiCount', { n: assignments.length }) : t('local')}
                  </small>
                  <ChevronRight size={15} />
                </button>
              </>
            )}
            {expanded && (
              <>
                <p>{t('costHint')}</p>
                <div className="lw-role-list">
                  {staff.map((r) => {
                    const a = picks[r];
                    const update = (patch: Partial<Assignment>) =>
                      setPicks({ ...picks, [r]: { role: r, instruction: '', ...a, ...patch } });
                    return (
                      <div key={r}>
                        <label className="lw-between">
                          {t(r)}
                          <select
                            aria-label={t(r)}
                            value={a?.characterId ?? ''}
                            onChange={(e) => update({ characterId: e.target.value })}
                          >
                            <option value="">{t('emptyCard')}</option>
                            {client.cards.map((c) => (
                              <option key={c.characterId} value={c.characterId}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        {a?.characterId && (
                          <input
                            placeholder={t('optional')}
                            aria-label={t('prompt')}
                            maxLength={240}
                            value={a.instruction}
                            onChange={(e) => update({ instruction: e.target.value })}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
                <button className="lw-primary" onClick={() => setExpanded(false)}>
                  <Check size={17} />
                  {t('aiCount', { n: assignments.length })}
                </button>
              </>
            )}
            {!expanded && (
              <>
                {assignments.length > 0 && <small>{t('costHint')}</small>}
                <WorldModelPicker client={client} model={worldModel} change={setWorldModel} />
                <CallLimitField value={budget} change={setBudget} disabled={client.busy} />
                {Number.isNaN(callLimit) && <small role="alert">{t('directorInvalid')}</small>}
                <button
                  data-action="create"
                  disabled={!company.trim() || client.busy || Number.isNaN(callLimit)}
                  className="lw-primary"
                  onClick={() =>
                    void client.create(company.trim(), assignments, worldModel, callLimit)
                  }
                >
                  {t('start')}
                  <ArrowUpRight size={17} />
                </button>
                <button
                  className="lw-pack-link"
                  data-action="manage-pack"
                  disabled={client.busy}
                  onClick={managePack}
                >
                  {t('packManage')}
                </button>
                {recent && (
                  <div className="lw-line">
                    <button
                      disabled={client.busy || needsPack(recent)}
                      onClick={() => void client.resume(recent.id)}
                    >
                      <span>
                        {t(recent.status === 'finished' ? 'review' : 'load')} · {recent.company}
                        <br />
                        <SaveLabel save={recent} />
                      </span>
                    </button>
                    <button onClick={() => setArchive(true)}>
                      <img src={savesIcon} alt="" width="19" />
                      {t('saves')}
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
export function Saves({ client }: { client: Client }) {
  const t = useWords();
  return (
    <div className="lw-stack lw-archive">
      <small>{t('saveHint')}</small>
      {client.world ? (
        <button disabled={client.busy} onClick={() => void client.leave()}>
          {t('newCompany')}
        </button>
      ) : (
        client.saves.map((x) => (
          <button
            key={x.id}
            className="lw-between"
            disabled={client.busy || needsPack(x)}
            onClick={() => void client.resume(x.id)}
          >
            <span className="lw-save-name">
              <b>{x.company}</b>
              <SaveLabel save={x} />
            </span>
            <span>
              {t('day', { n: x.roundIndex + 1 })} · {money(x.cash)}
            </span>
            <ChevronRight size={15} />
          </button>
        ))
      )}
    </div>
  );
}

export type Props = { client: Client; w: WorldView };
function CashChart({ w }: { w: WorldView }) {
  const t = useWords();
  // 经营挑战在第 30 天结束后仍可能有旧单清算流水。
  const end = w.ledger.reduce((day, row) => Math.max(day, row.day), w.day);
  const balances = Array<number>(end + 1).fill(0);
  balances[0] = initialCash;
  for (const row of w.ledger) balances[row.day] = balances[row.day]! + row.amount;
  for (let i = 1; i <= end; i++) balances[i] = balances[i]! + balances[i - 1]!;
  const low = Math.min(initialCash - 1000, ...balances);
  const high = Math.max(initialCash + 1000, ...balances);
  const x = (day: number) => (1000 * day) / end;
  const y = (cash: number) => 100 - ((cash - low) * 90) / (high - low);
  const points = balances.map((cash, i) => x(i) + ',' + y(cash)).join(' ');
  return (
    <div className="lw-curve">
      <div className="lw-between">
        <b>{t('trend')}</b>
        <small>
          {t('initial')} {money(initialCash)}
        </small>
      </div>
      <svg viewBox="0 0 1000 110" preserveAspectRatio="none" role="img" aria-label={t('trend')}>
        <defs>
          <linearGradient id="lw-area" x2="0" y2="1">
            <stop stopColor="var(--lw-accent-ink)" stopOpacity=".25" />
            <stop offset="1" stopColor="var(--lw-accent-ink)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line
          x1="0"
          x2="1000"
          y1={y(initialCash)}
          y2={y(initialCash)}
          stroke="#6a8b944f"
          strokeDasharray="5 6"
        />
        <polygon fill="url(#lw-area)" points={'0,110 ' + points + ' 1000,110'} />
        <polyline
          fill="none"
          stroke="var(--lw-accent-ink)"
          vectorEffect="non-scaling-stroke"
          strokeWidth="2.5"
          points={points}
        />
        {balances.map((cash, i) => (
          <rect key={i} x={x(i) - 500 / end} width={1000 / end} height="110" fill="transparent">
            <title>
              {i ? t('day', { n: i }) : t('initial')} · {money(cash)}
            </title>
          </rect>
        ))}
      </svg>
      <div className="lw-between">
        <small>{t('initial')}</small>
        <small>
          {t('day', { n: end })} · {money(w.cash)}
        </small>
      </div>
    </div>
  );
}
export function Ledger({ w }: Props) {
  const t = useWords();
  const income = w.ledger.reduce((sum, x) => sum + Math.max(0, x.amount), 0);
  return (
    <div className="lw-stack">
      <div className="lw-line">
        <img src={cashIcon} width="36" alt="" />
        <h2>
          {t('cash')} · {money(w.cash)}
        </h2>
        {w.closed && (
          <strong className={w.cash > initialCash ? 'lw-credit' : 'lw-debit'}>
            {t(w.cash > initialCash ? 'success' : 'loss')}
          </strong>
        )}
      </div>
      <div className="lw-facts">
        <span>
          {t('initial')} {money(initialCash)}
        </span>
        <span>
          {t('income')} {money(income)}
        </span>
        <span>
          {t('out')} {money(initialCash + income - w.cash)}
        </span>
        <b className={w.cash < initialCash ? 'lw-debit' : 'lw-credit'}>
          {t('net')} {money(w.cash - initialCash)}
        </b>
      </div>
      {!w.closed && (
        <p>
          {t('balance')} · {money(overhead)}
        </p>
      )}
      <CashRecords w={w} />
    </div>
  );
}

export function CashRecords({ w }: Pick<Props, 'w'>) {
  const t = useWords();
  return (
    <>
      <CashChart w={w} />
      <h4>{t('deal')}</h4>
      {!w.ledger.length && <p>{t('noLedger')}</p>}
      {w.ledger
        .slice()
        .reverse()
        .map((row, i) => (
          <div className="lw-record lw-between" key={i}>
            <small>{t('day', { n: row.day })}</small>
            <span>{row.label}</span>
            <b className={row.amount < 0 ? 'lw-debit' : 'lw-credit'}>{money(row.amount)}</b>
          </div>
        ))}
    </>
  );
}
export function History({ client, w }: Props) {
  const t = useWords();
  const log = (
    <>
      <div className="lw-line">
        <img src={historyIcon} width="30" alt="" />
        <b>{callSummary(t, w)}</b>
      </div>
      {!w.log.length && <p>{t('empty')}</p>}
      {w.log
        .slice()
        .reverse()
        .map((l, i) => (
          <div key={i} className="lw-record">
            <b>
              {l.role === 'rivalA' || l.role === 'rivalB'
                ? w.rivals[l.role === 'rivalA' ? 0 : 1]?.name
                : t(l.role)}{' '}
              · {t(l.purpose === 'market' ? 'marketAction' : l.purpose)}
            </b>
            <small>
              {' '}
              {t('day', { n: l.day })} ·{' '}
              {l.source === 'model' ? w.people.find((x) => x.role === l.role)?.model : t('local')}
            </small>
            <p>
              {l.subject} · {l.note}
            </p>
            <small>
              {t('source')} · {t(staff.some((r) => r === l.role) ? 'private' : 'public')}
            </small>
          </div>
        ))}
    </>
  );
  return (
    <div className="lw-stack">
      <ModelSettings
        client={client}
        w={w}
        key={JSON.stringify([w.id, w.callLimit, w.director?.model, w.director?.limits])}
      />
      {w.director ? (
        <DirectorDesk client={client} w={w} director={w.director}>
          {log}
        </DirectorDesk>
      ) : (
        log
      )}
    </div>
  );
}
