import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import {
  detailDays,
  graceDays,
  monthStart,
  monthEnd,
  monthNumber,
} from '../../../../../../shared/games/limea-world/calendar';
import type { MarketView, MonthReport } from '../../../../../../shared/games/limea-world/market';
import {
  accruedWages,
  initialCash,
  monthlyPayroll,
} from '../../../../../../shared/games/limea-world/world';
import { CashRecords, money, useWords, type Props } from './panels';
import { Contracts, License, Listings, Offers } from './market-trade';
import { picture } from './pack';
import './market-desk.css';

const reportIcon = picture('icons/history.svg');
const marketIcon = picture('icons/news.svg');
type Market = { market: MarketView };

export function MarketBrief({ market, day }: Market & { day: number }) {
  const t = useWords();
  if (market.verdict !== 'running') return t(market.months?.length ? 'marketClosed' : 'finish');
  if (market.arrears)
    return t('marketGraceBrief', {
      amount: money(market.arrears),
      day: monthStart(day) + graceDays - 1,
    });
  const latest = market.months?.at(-1);
  if (latest?.day === day - 1)
    return t('marketNewMonth', { m: monthNumber(latest.day), amount: money(latest.profit) });
  const offer = market.offers
    .filter((o) => !o.bid && !o.blocked)
    .sort((a, b) => a.deadline - b.deadline)[0];
  if (offer)
    return offer.deadline === day
      ? t('marketDue', { amount: money(offer.budget) })
      : t('marketOpen', { day: offer.deadline });
  return t('briefTitle') + ' · ' + t('marketProfit') + ' ' + money(market.profit);
}

function LegacyClosing({ market, cash, payroll }: Market & { cash: number; payroll: number }) {
  const t = useWords();
  const income = market.reports.reduce(
    (sum, r) => sum + r.sales - r.returned + r.media + r.services,
    0,
  );
  return (
    <section className="lw-market-sheet lw-market-summary">
      <h3>
        {t('marketSummary')}
        <strong className={market.verdict === 'profit' ? 'lw-credit' : 'lw-debit'}>
          {t(
            market.verdict === 'profit'
              ? 'marketWin'
              : market.verdict === 'default'
                ? 'marketDefault'
                : 'marketLoss',
          )}
        </strong>
      </h3>
      <dl>
        <div>
          <dt>{t('marketIncome')}</dt>
          <dd>{money(income)}</dd>
        </div>
        <div>
          <dt>{t('marketCosts')}</dt>
          <dd>{money(income - market.profit)}</dd>
        </div>
        <div>
          <dt>{t('marketFixed')}</dt>
          <dd data-monthly-payroll="">{money(payroll)}</dd>
        </div>
        <div>
          <dt>{t('marketCashDelta')}</dt>
          <dd>{money(cash - initialCash)}</dd>
        </div>
      </dl>
      <small>{t('marketClearing')}</small>
    </section>
  );
}

function MonthlyResults({ months }: { months: MonthReport[] }) {
  const t = useWords();
  const [selected, select] = useState<number>();
  const report = months.find((r) => r.day === selected) ?? months.at(-1);
  if (!report) return null;
  return (
    <section className="lw-market-sheet lw-market-report" data-market-month={report.day}>
      <h3>
        <img src={reportIcon} alt="" />
        {t('marketSummary')}
        <select
          aria-label={t('marketMonths')}
          value={report.day}
          onChange={(e) => select(Number(e.target.value))}
        >
          {months.map(({ day }) => (
            <option key={day} value={day}>
              {t('marketMonthRange', { m: monthNumber(day), start: monthStart(day), end: day })}
            </option>
          ))}
        </select>
      </h3>
      <dl>
        <div>
          <dt>{t('marketOpening')}</dt>
          <dd>{money(report.opening)}</dd>
        </div>
        <div>
          <dt>{t('marketClosing')}</dt>
          <dd>{money(report.closing)}</dd>
        </div>
        <div>
          <dt>{t('marketInflow')}</dt>
          <dd>{money(report.income)}</dd>
        </div>
        <div>
          <dt>{t('marketOutflow')}</dt>
          <dd>{money(report.expenses)}</dd>
        </div>
        <div>
          <dt>{t('marketPayroll')}</dt>
          <dd data-monthly-payroll="">{money(report.payroll)}</dd>
        </div>
        <div>
          <dt>{t('marketDebt')}</dt>
          <dd className={report.arrears ? 'lw-debit' : undefined}>{money(report.arrears)}</dd>
        </div>
        <div>
          <dt>{t('marketCashDelta')}</dt>
          <dd>{money(report.closing - report.opening)}</dd>
        </div>
        <div>
          <dt>{t('marketMonthlyProfit')}</dt>
          <dd className={report.profit < 0 ? 'lw-debit' : 'lw-credit'}>{money(report.profit)}</dd>
        </div>
      </dl>
      <small>{t('marketMonthHint')}</small>
    </section>
  );
}

function Reports({ market }: Market) {
  const t = useWords();
  const [selected, select] = useState<number>();
  const report = market.reports.find((r) => r.day === selected) ?? market.reports.at(-1);
  return (
    <section className="lw-market-sheet lw-market-report" data-market-report={report?.day}>
      <h3>
        <img src={reportIcon} alt="" />
        {t('marketReports')}
        {report && (
          <select
            aria-label={t('marketReportDay')}
            value={report.day}
            onChange={(e) => select(Number(e.target.value))}
          >
            {market.reports.map((r) => (
              <option key={r.day} value={r.day}>
                {t('day', { n: r.day })}
              </option>
            ))}
          </select>
        )}
      </h3>
      <small>{t('marketDetailDays', { n: detailDays })}</small>
      {report ? (
        <>
          {report.headline && <p>{report.headline}</p>}
          <dl>
            <div>
              <dt>{t('reach')}</dt>
              <dd>{report.reach.toLocaleString()}</dd>
            </div>
            <div>
              <dt>{t('orders')}</dt>
              <dd>{report.orders}</dd>
            </div>
            <div>
              <dt>{t('refunds')}</dt>
              <dd>{report.refunds}</dd>
            </div>
            <div>
              <dt>{t('marketSales')}</dt>
              <dd>{money(report.sales)}</dd>
            </div>
            <div>
              <dt>{t('marketRefunds')}</dt>
              <dd>{money(report.returned)}</dd>
            </div>
            <div>
              <dt>{t('marketReleased')}</dt>
              <dd>{money(report.released)}</dd>
            </div>
            <div>
              <dt>{t('marketMedia')}</dt>
              <dd>{money(report.media)}</dd>
            </div>
            <div>
              <dt>{t('marketServices')}</dt>
              <dd>{money(report.services)}</dd>
            </div>
          </dl>
        </>
      ) : (
        <p>{t('marketWaitReport')}</p>
      )}
    </section>
  );
}

function Watch({
  market,
  w,
  showReports,
}: Market & Pick<Props, 'w'> & { showReports: () => void }) {
  const t = useWords();
  const latest = market.reports.at(-1);
  return (
    <section className="lw-market-sheet">
      <h3>
        <img src={marketIcon} alt="" />
        {t('marketWatch')}
      </h3>
      <p>{t(market.openSource ? 'marketFree' : 'marketPending')}</p>
      <dl>
        {market.rivals.map((r, index) => (
          <div key={index}>
            <dt>{w.rivals[index]?.name}</dt>
            <dd>{r.active ? money(r.price) : t('marketInactive')}</dd>
          </div>
        ))}
      </dl>
      {latest && (
        <button className="lw-between lw-market-headline" onClick={showReports}>
          <span>
            <small>
              {t('day', { n: latest.day })} · {t('marketReports')}
            </small>
            {latest.headline ||
              t('orders') + ' ' + latest.orders + ' · ' + t('refunds') + ' ' + latest.refunds}
          </span>
          <ArrowRight size={15} />
        </button>
      )}
    </section>
  );
}

const pages = ['overview', 'reports', 'months', 'ledger'] as const;
export function MarketDesk({ w, market, client }: Market & Props) {
  const t = useWords();
  const months = market.months ?? [];
  const legacy = w.closed && !months.length;
  const [page, setPage] = useState<(typeof pages)[number]>(
    months.at(-1)?.day === w.day - 1 || (w.closed && !legacy) ? 'months' : 'overview',
  );
  const trade = {
    act: client.act,
    disabled: client.busy || !!w.task || w.status !== 'active' || w.closed,
  };
  const available = w.cash - market.held;
  const payroll = monthlyPayroll(w);
  const promotionReserve = w.commerce?.promotions.campaigns.reduce((n, c) => n + c.held, 0) ?? 0;
  const labels = {
    overview: t(legacy ? 'finish' : 'marketOverview'),
    reports: t('marketReports'),
    months: t('marketMonths'),
    ledger: t('marketLedger'),
  };
  return (
    <div className="lw-stack lw-market" data-market-verdict={market.verdict}>
      <header className="lw-facts">
        <span>
          {t('marketAvailable')}
          <b>{money(available)}</b>
        </span>
        <span>
          {t('marketHeld')}
          <b>{money(market.held)}</b>
        </span>
        <span>
          {t('marketCash')}
          <b>{money(w.cash)}</b>
        </span>
        <span>
          {t('marketProfit')}
          <b className={market.profit < 0 ? 'lw-debit' : 'lw-credit'}>{money(market.profit)}</b>
        </span>
      </header>
      {market.held > 0 && <small>{t('marketHeldHint')}</small>}
      {promotionReserve > 0 && <small>{t('shopHeld', { amount: money(promotionReserve) })}</small>}
      {!legacy && market.arrears > 0 && (
        <strong className="lw-debit" role="status">
          {t(w.closed ? 'marketBankrupt' : 'marketGrace', {
            day: w.closed ? w.day : monthStart(w.day) + graceDays - 1,
            amount: money(market.arrears),
          })}
        </strong>
      )}
      <div className="lw-line lw-market-pages" role="group" aria-label={t('money')}>
        {pages
          .filter((name) => name !== 'months' || months.length > 0)
          .map((name) => (
            <button
              key={name}
              data-market-page={name}
              aria-pressed={name === page}
              onClick={() => setPage(name)}
            >
              {labels[name]}
            </button>
          ))}
        {!w.closed && (
          <small data-expected-payroll="">
            {t('marketWages', { amount: money(payroll), day: monthEnd(w.day) })}
            {market.wageReserve > 0 && (
              <> · {t('marketReserved', { amount: money(market.wageReserve) })}</>
            )}
            {!!w.staffing?.hires.length && (
              <> · {t('staffAccrued', { amount: money(accruedWages(w)) })}</>
            )}
          </small>
        )}
        {legacy && market.arrears > 0 && (
          <b className="lw-debit">{t('marketUnpaid', { amount: money(market.arrears) })}</b>
        )}
      </div>
      <div hidden={page !== 'overview'}>
        <div className="lw-market-spread">
          <div className="lw-stack">
            {legacy && <LegacyClosing market={market} cash={w.cash} payroll={payroll} />}
            {!w.closed && (
              <>
                <Offers offers={market.offers} {...trade} />
                <Listings w={w} {...trade} />
              </>
            )}
            <Contracts contracts={market.contracts} />
          </div>
          <aside className="lw-stack">
            {!w.closed && <License owned={market.tools} cash={available} {...trade} />}
            <Watch market={market} w={w} showReports={() => setPage('reports')} />
          </aside>
        </div>
      </div>
      {page === 'reports' && <Reports market={market} />}
      {page === 'months' && <MonthlyResults months={months} />}
      {page === 'ledger' && <CashRecords w={w} />}
    </div>
  );
}
