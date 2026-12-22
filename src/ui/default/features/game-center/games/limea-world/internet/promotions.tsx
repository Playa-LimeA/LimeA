import { useState } from 'react';
import { ArrowUpRight, CalendarCheck, Search, Video } from 'lucide-react';
import { listed, type ShopWorld } from '../../../../../../../shared/games/limea-world/commerce';
import { hostedSites } from '../../../../../../../shared/games/limea-world/hosting';
import {
  creators,
  keywordRelevance,
  marketplace,
  promotionLimit,
  type Creator,
  type Campaign,
  type PromotionCommand,
} from '../../../../../../../shared/games/limea-world/promotions';
import { lastDay } from '../../../../../../../shared/games/limea-world/world';
import { money, useWords } from '../panels';
import { picture } from '../pack';
import type { CommercePageProps } from './commerce-desk';
import './promotions.css';

type Send = (cmd: PromotionCommand) => void;
type Target = { project: number; host: string };
type FormProps = { w: ShopWorld; target: Target; send: Send };

function Bid({ w, target, send }: FormProps) {
  const t = useWords();
  const product = w.projects.find((p) => p.id === target.project)!;
  const [channel, select] = useState<'search' | 'video'>('search');
  const search = channel === 'search';
  const [term, edit] = useState(product.title.slice(0, 24));
  const [bid, changeBid] = useState('2');
  const [daily, changeDaily] = useState('120');
  const [total, changeTotal] = useState('360');
  const keyword = search ? term.trim() : '';
  const fit = search ? keywordRelevance(product.title + ' ' + product.description, keyword) : 1;
  const blocked = !fit
    ? t('adsKeywordWarning')
    : Number(bid) > Number(daily) || Number(daily) > Number(total)
      ? t('adsLimitWarning')
      : Number(bid) > w.cash - w.market.held
        ? t('adsLowBalance')
        : '';
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked)
          send({
            kind: 'promotion',
            action: 'create',
            ...target,
            channel,
            keyword,
            bid: Number(bid),
            daily: Number(daily),
            total: Number(total),
          });
      }}
    >
      <div className="wp-row">
        <button type="button" aria-pressed={search} onClick={() => select('search')}>
          <Search size={16} />
          {t('adsSearch')}
        </button>
        <button type="button" aria-pressed={!search} onClick={() => select('video')}>
          <Video size={16} />
          {t('adsVideo')}
        </button>
      </div>
      <p>{search ? t('adsSearchRule') : t('adsVideoRule')}</p>
      <div className="wp-fields">
        {search && (
          <label>
            {t('adsKeyword')}
            <input required maxLength={24} value={term} onChange={(e) => edit(e.target.value)} />
          </label>
        )}
        <label>
          {t(search ? 'adsBidClick' : 'adsBidView')}
          <input
            type="number"
            required
            min={1}
            max={20}
            value={bid}
            onChange={(e) => changeBid(e.target.value)}
          />
        </label>
        <label>
          {t('adsDaily')}
          <input
            type="number"
            required
            min={1}
            max={100000}
            value={daily}
            onChange={(e) => changeDaily(e.target.value)}
          />
        </label>
        <label>
          {t('adsTotal')}
          <input
            type="number"
            required
            min={1}
            max={100000}
            value={total}
            onChange={(e) => changeTotal(e.target.value)}
          />
        </label>
      </div>
      <div className="wp-row">
        <p role="status" data-error={!!blocked}>
          {blocked || (fit === 0.5 ? t('adsRelated') : '') + t('adsReserve')}
        </p>
        <button
          type="submit"
          className="wp-start"
          disabled={!!blocked}
          data-testid="promotion-create"
        >
          {t('adsLaunch')}
        </button>
      </div>
    </form>
  );
}

function Booking({ w, target, send }: FormProps) {
  const t = useWords();
  return (
    <>
      <p>{t('adsBookingRule')}</p>
      <div className="wp-fields">
        {(Object.keys(creators) as Creator[]).map((id) => {
          const author = creators[id],
            end = w.day + author.days - 1;
          const busy = w.commerce.promotions.campaigns.find(
            (c) => c.author === id && !c.stopped && c.end >= w.day,
          );
          const reason = busy
            ? t('adsBusy', { day: busy.end })
            : end > lastDay
              ? t('adsNoTime')
              : author.fee > w.cash - w.market.held
                ? t('adsNoFunds')
                : '';
          return (
            <div className="wp-book" key={id}>
              <h3>
                <CalendarCheck size={17} />
                {author.name}
              </h3>
              <p>{id === 'blogA' ? t('adsReview') : t('adsClip')}</p>
              <b>
                {t('adsFee', {
                  fee: money(author.fee),
                  days: author.days,
                  rate: author.commission,
                })}
              </b>
              <button
                className="wp-start"
                disabled={!!reason}
                data-testid={'promotion-book-' + id}
                onClick={() => send({ kind: 'promotion', action: 'book', ...target, creator: id })}
              >
                {reason || t('adsBook', { start: w.day, end })}
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

function CampaignRow({ c, w, send }: { c: Campaign; w: ShopWorld; send: Send }) {
  const t = useWords();
  const a = c.placement;
  const paid = c.spent > 0 && !!c.author;
  const ended = w.closed || c.end < w.day || (!c.author && c.budget - c.spent < c.bid);
  const status = c.stopped
    ? t('adsStopped')
    : ended
      ? t('adsClosed')
      : c.unavailable
        ? t('adsBroken')
        : paid
          ? t('adsCollab')
          : !c.held
            ? t('adsPaused')
            : c.author
              ? t('adsScheduled')
              : t('adsActive');
  const rows = w.commerce.promotions.orders.filter((row) => row.campaign === c.id);
  let revenue = 0,
    orders = 0,
    refunds = 0,
    pending = 0,
    fees = 0;
  for (const row of rows) {
    const count = row.ids.length - row.refunds.length;
    orders += row.ids.length;
    refunds += row.refunds.length;
    if (!w.closed && w.day <= row.day + 2) pending += count * row.price;
    else {
      revenue += count * row.price;
      fees += count * row.commission;
    }
  }
  return (
    <article data-campaign={c.id}>
      <div className="wp-row">
        <strong>
          #{c.id} ·{' '}
          {a.creator ??
            (a.kind === 'search' ? t('adsTerm', { keyword: a.keyword }) : t('adsVideo'))}
        </strong>
        <span>{status}</span>
        {!paid && !ended && !c.stopped && (
          <button
            data-testid={'promotion-stop-' + c.id}
            onClick={() => send({ kind: 'promotion', action: 'stop', id: c.id })}
          >
            {c.author ? t('adsCancel') : t('adsStop')}
          </button>
        )}
      </div>
      <p>
        《{a.title}》 · {a.host}
        {a.version ? ' v' + a.version : ''} ·{' '}
        {c.author
          ? t('adsSchedule', { start: c.start, end: c.end })
          : t('adsTerms', { day: c.start, bid: money(c.bid), daily: money(c.daily) })}
      </p>
      <div className="wp-totals">
        <div>
          {t('adsViews')}
          <b>{c.impressions}</b>
        </div>
        <div>
          {t('adsClicks')}
          <b>{c.clicks}</b>
        </div>
        <div>
          {t('adsVisits')}
          <b>{c.visits}</b>
        </div>
        <div>
          {t('adsSales')}
          <b>
            {orders} / {refunds}
          </b>
        </div>
        <div>
          {t('adsSpend')}
          <b>
            {money(c.spent)} / {money(c.budget)}
          </b>
        </div>
        <div>
          {t('adsRevenue')}
          <b>{money(revenue)}</b>
        </div>
      </div>
      {a.host !== marketplace && (
        <p>
          {t('adsFailures', {
            broken: c.broken,
            blocked: c.blocked,
            trials: c.trials,
            attempts: c.attempts,
          })}
        </p>
      )}
      <p>
        {t('adsHeld', { held: money(c.held), pending: money(pending) })}
        {c.author ? ' · ' + t('adsCommission', { amount: money(fees) }) : ''} ·{' '}
        {t('adsNet', { amount: money(revenue - fees - c.spent) })}
      </p>
    </article>
  );
}

export function PromotionsPage({ desk, host, go }: CommercePageProps) {
  const t = useWords();
  const { w } = desk;
  const creatorPage = host === 'creators.world';
  const { campaigns } = w.commerce.promotions;
  const products = listed(w);
  const [selected, choose] = useState(0);
  const [address, setAddress] = useState(marketplace);
  const [notice, setNotice] = useState('');
  const product = products.find((p) => p.id === selected) ?? products[0];
  const sites = hostedSites(w.commerce.hosting, w.day).filter(
    (site) => site.project === product?.id,
  );
  const history = campaigns.filter((c) => !!c.author === creatorPage).reverse();
  const valid = address === marketplace || sites.some((site) => site.host === address);
  const send: Send = (cmd) => {
    setNotice('');
    void desk.act(cmd).then((ok) => setNotice(ok ? '' : t('adsFailed')));
  };
  return (
    <main className="wn-promotions" data-testid="world-promotions">
      <header className="wp-row">
        <img src={picture('icons/' + (creatorPage ? 'staff' : 'competition') + '.svg')} alt="" />
        <div>
          <h1>{creatorPage ? t('adsCreators') : t('adsCenter')}</h1>
          <small>{t('adsBalance', { day: w.day, amount: money(w.cash - w.market.held) })}</small>
        </div>
        <button onClick={() => go(creatorPage ? 'ads.world' : 'creators.world')}>
          {creatorPage ? t('adsPlace') : t('adsCreators')}
          <ArrowUpRight size={15} />
        </button>
      </header>
      {notice && <p role="alert">{notice}</p>}
      {!w.closed && (
        <section>
          <h2>{creatorPage ? t('adsRequest') : t('adsNew')}</h2>
          {!product ? (
            <p>{t('adsNoSoftware')}</p>
          ) : campaigns.length >= promotionLimit ? (
            <p>{t('adsMax', { limit: promotionLimit })}</p>
          ) : (
            <fieldset disabled={desk.disabled}>
              <div className="wp-fields">
                <label>
                  {t('adsProduct')}
                  <select
                    value={product.id}
                    onChange={(e) => {
                      choose(Number(e.target.value));
                      setAddress(marketplace);
                    }}
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title} · {money(p.price)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('adsLanding')}
                  <select value={address} onChange={(e) => setAddress(e.target.value)}>
                    <option value={marketplace}>
                      {t('adsMarket')} · {marketplace}
                    </option>
                    {!valid && (
                      <option disabled value={address}>
                        {address}
                        {t('adsInvalid')}
                      </option>
                    )}
                    {sites.map((site) => (
                      <option key={site.host} value={site.host}>
                        {t('adsSite')} · {site.host}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {!valid ? (
                <p role="alert">{t('adsChoose')}</p>
              ) : creatorPage ? (
                <Booking w={w} target={{ project: product.id, host: address }} send={send} />
              ) : (
                <Bid
                  key={product.id}
                  w={w}
                  target={{ project: product.id, host: address }}
                  send={send}
                />
              )}
            </fieldset>
          )}
          <div className="wp-row wp-links">
            <button onClick={() => go(marketplace)}>
              {t('adsMarket')}
              <ArrowUpRight size={15} />
            </button>
            <button onClick={() => go('cloud.world')}>
              {t('adsManage')}
              <ArrowUpRight size={15} />
            </button>
          </div>
        </section>
      )}
      <section>
        <h2>
          {creatorPage ? t('adsPartnerships') : t('adsHistory')} · {history.length}
        </h2>
        <p>{history.length ? t('adsRule') : t('adsEmpty')}</p>
        <fieldset disabled={desk.disabled}>
          {history.map((c) => (
            <CampaignRow key={c.id} c={c} w={w} send={send} />
          ))}
        </fieldset>
      </section>
    </main>
  );
}
