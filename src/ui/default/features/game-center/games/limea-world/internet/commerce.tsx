import { useState } from 'react';
import { detailDays } from '../../../../../../../shared/games/limea-world/calendar';
import {
  commerceHosts,
  shopVendors,
  vendors,
  serviceTerms,
  contribution,
  listed,
} from '../../../../../../../shared/games/limea-world/commerce';
import { orderDetails } from '../../../../../../../shared/games/limea-world/promotions';
import { money, useWords, Brand } from '../panels';
import { picture } from '../pack';
import { Offers, License, Contracts } from '../market-trade';
import { StaffingDesk } from '../staffing';
import type { CommerceDesk, CommercePageProps } from './commerce-desk';
import { HostingPage } from './hosting';
import { PromotionsPage } from './promotions';
import './commerce.css';

function Purchases({ w, disabled, act }: CommerceDesk) {
  const t = useWords();
  const receipts = w.commerce.shop.licenses;
  return (
    <section className="ws-list">
      {!receipts.length && <p>{t('shopNoPurchases')}</p>}
      {receipts
        .slice()
        .reverse()
        .map((l) => {
          const canRefund = l.status === 'pending' && !l.used && w.day < l.day + 2;
          return (
            <article key={l.id}>
              <div>
                <small>{t('shopReceipt', { id: l.id, day: l.day })}</small>
                <h3>{vendors[l.vendor].name}</h3>
              </div>
              <b>{money(l.price)}</b>
              {canRefund ? (
                <button
                  data-shop-refund={l.id}
                  disabled={disabled}
                  onClick={() => void act({ kind: 'shop', action: { op: 'refund', order: l.id } })}
                >
                  {t('shopRefund', { amount: money(l.price) })}
                </button>
              ) : (
                <small>
                  {t(l.status === 'returned' ? 'shopReturned' : l.used ? 'shopUsed' : 'shopFinal')}
                </small>
              )}
            </article>
          );
        })}
    </section>
  );
}
function Sales({ desk: { w }, go }: CommercePageProps) {
  const t = useWords();
  const [limit, more] = useState(20);
  const [query, search] = useState('');
  const text = query.trim().toLowerCase();
  const titles = new Map(w.projects.map((p) => [p.id, p.title]));
  const history = orderDetails(w.commerce.promotions).reverse();
  const orders = text
    ? history.filter((o) =>
        [
          o.id,
          titles.get(o.project),
          o.host,
          o.campaign ? t('shopCampaign', { id: o.campaign }) : t('shopOrganic'),
          o.refunded ? t('shopReturned') : '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(text),
      )
    : history;
  const apps = listed(w);
  return (
    <div className="lw-market-spread">
      <section className="ws-list">
        <small>{t('marketDetailDays', { n: detailDays })}</small>
        {history.length > 0 && (
          <div className="lw-line">
            <input
              type="search"
              aria-label={t('shopSearch')}
              placeholder={t('shopSearch')}
              value={query}
              onChange={(e) => {
                search(e.target.value);
                more(20);
              }}
            />
            <small>{t('shopCount', { n: orders.length })}</small>
          </div>
        )}
        {!orders.length && <p>{t(history.length ? 'shopNone' : 'shopEmpty')}</p>}
        {orders.slice(0, limit).map((o) => {
          const name = titles.get(o.project);
          const version =
            o.version &&
            w.commerce.hosting.versions.find(
              (v) => v.project === o.project && v.version === o.version,
            );
          return (
            <article key={o.id} data-sale={o.id}>
              <div>
                <small>{t('shopReceipt', { day: o.day, id: o.id })}</small>
                <h3>{name}</h3>
                <small>
                  {o.host}
                  {o.version ? ' · v' + o.version : ''} ·{' '}
                  {o.campaign ? t('shopCampaign', { id: o.campaign }) : t('shopOrganic')}
                </small>
                {!!version && (
                  <details>
                    <summary>{t('shopAtSale', { day: version.day })}</summary>
                    <strong>{version.title}</strong>
                    <p>{version.body}</p>
                  </details>
                )}
              </div>
              <div>
                <b>{money(o.price)}</b> ·{' '}
                {t(
                  o.refunded
                    ? 'shopReturned'
                    : !w.closed && w.day <= o.day + 2
                      ? 'shopPending'
                      : 'shopFinal',
                )}
                {!o.refunded && !!o.commission && (
                  <small>
                    {t('shopCut', { amount: money(o.commission) })} ·{' '}
                    {t('shopNet', { amount: money(o.price - o.commission) })}
                  </small>
                )}
              </div>
            </article>
          );
        })}
        {orders.length > limit && <button onClick={() => more(limit + 20)}>{t('shopMore')}</button>}
      </section>
      <aside>
        <h3>{t('shopOwn')}</h3>
        {!apps.length && <p>{t('shopNoProducts')}</p>}
        {apps.map((p) => (
          <p key={p.id}>
            <strong>{p.title}</strong> · {money(p.price)}
          </p>
        ))}
        <div className="lw-line">
          <button onClick={() => go('cloud.world')}>{t('netCloud')}</button>
          <button onClick={() => go('ads.world')}>{t('netAds')}</button>
          <button onClick={() => go('creators.world')}>{t('netCreators')}</button>
        </div>
      </aside>
    </div>
  );
}
function Tools({ desk: { w, act, disabled }, go }: CommercePageProps) {
  const t = useWords(),
    shop = w.commerce.shop;
  const cash = w.cash - w.market.held;
  const term = serviceTerms(w.commerce, w.market.tools);
  const products = listed(w);
  return (
    <div className="lw-market-spread">
      <div>
        <section className="ws-list">
          {products.map((p) => (
            <article key={p.id} data-shop-product={p.id}>
              <Brand name={w.company} />
              <div className="ws-product">
                <small>
                  {w.company} · {t('shopOwn')}
                </small>
                <h3>{p.title}</h3>
                <p>{p.description}</p>
              </div>
              <b>{money(p.price)}</b>
            </article>
          ))}
          {shopVendors.map((v) => {
            const item = vendors[v],
              rival = w.market.rivals[item.index];
            const owned = shop.licenses.some((l) => l.vendor === v && l.status !== 'returned');
            const wait = shop.licenses.some((l) => l.vendor === v && l.day === w.day);
            const tried = shop.tried.includes(v);
            return (
              <article key={v}>
                <Brand name={item.name} />
                <div>
                  <h3>{item.name}</h3>
                  <small>
                    {t('shopCost', { amount: money(400 - item.saving), days: item.days })}
                  </small>
                  {tried && !owned && (
                    <strong data-shop-trial={v}>
                      {t('shopTest', {
                        amount: money(Math.max(0, term.cost - (400 - item.saving))),
                        days: Math.max(0, term.days - item.days),
                      })}
                    </strong>
                  )}
                </div>
                <div className="lw-line">
                  {!tried && !owned && rival?.active && (
                    <button
                      disabled={disabled}
                      data-shop-try={v}
                      onClick={() => void act({ kind: 'shop', action: { op: 'try', vendor: v } })}
                    >
                      {t('shopTry')}
                    </button>
                  )}
                  {owned || !rival?.active || wait ? (
                    <strong>{t(owned ? 'shopDone' : wait ? 'shopWait' : 'shopUnavailable')}</strong>
                  ) : (
                    <button
                      className="lw-primary"
                      disabled={disabled || cash < rival.price}
                      data-shop-buy={v}
                      onClick={() =>
                        void act({
                          kind: 'shop',
                          action: { op: 'buy', vendor: v, price: rival.price },
                        })
                      }
                    >
                      {t('shopBuy', { amount: money(rival.price) })}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </section>
        <p>{t('shopTerms')}</p>
      </div>
      <aside>
        <License owned={w.market.tools} cash={cash} act={act} disabled={disabled} />
        <button onClick={() => go('codeharbor.world')}>{t('shopOpen')} ↗</button>
      </aside>
    </div>
  );
}
function Store(props: CommercePageProps) {
  const [tab, pick] = useState<'shopTools' | 'shopReceipts' | 'shopSales'>('shopTools');
  const t = useWords();
  return (
    <>
      <nav>
        {(['shopTools', 'shopReceipts', 'shopSales'] as const).map((key) => (
          <button
            key={key}
            data-shop-tab={key}
            aria-pressed={tab === key}
            onClick={() => pick(key)}
          >
            {t(key)}
          </button>
        ))}
      </nav>
      {tab === 'shopTools' ? (
        <Tools {...props} />
      ) : tab === 'shopReceipts' ? (
        <Purchases {...props.desk} />
      ) : (
        <Sales {...props} />
      )}
    </>
  );
}
function Repository({ w, act, disabled }: CommerceDesk) {
  const t = useWords(),
    available = w.market.openSource,
    shop = w.commerce.shop;
  return (
    <section className="lw-market-spread">
      <div>
        <small>README.md</small>
        <h3>{t('shopOpen')}</h3>
        <p>{t('shopIntro')}</p>
        <p>{t('shopEffect')}</p>
      </div>
      <aside>
        <h3>{t(available ? 'shopRelease' : 'shopBeta')}</h3>
        {available && (
          <div className="lw-line">
            <button
              className="lw-primary"
              data-shop-install
              disabled={disabled || shop.installed}
              onClick={() => void act({ kind: 'shop', action: { op: 'install' } })}
            >
              {t(shop.installed ? 'shopInstalled' : 'shopInstall')}
            </button>
            <button
              disabled={disabled || shop.supported || w.cash - w.market.held < contribution}
              data-shop-support
              onClick={() => void act({ kind: 'shop', action: { op: 'support' } })}
            >
              {shop.supported
                ? t('shopSupported')
                : t('shopSupport', { amount: money(contribution) })}
            </button>
          </div>
        )}
      </aside>
    </section>
  );
}
function Jobs({ desk: { w, disabled, act, roster }, go }: CommercePageProps) {
  const t = useWords();
  const [hiring, showHiring] = useState(false);
  return (
    <>
      {roster && (
        <nav>
          <button data-jobs-tab="offers" aria-pressed={!hiring} onClick={() => showHiring(false)}>
            {t('marketOffers')}
          </button>
          <button data-jobs-tab="staffing" aria-pressed={hiring} onClick={() => showHiring(true)}>
            {t('staffDesk')}
          </button>
        </nav>
      )}
      {hiring && roster ? (
        <StaffingDesk roster={roster} act={act} disabled={disabled} />
      ) : (
        <div className="lw-market-spread">
          <Offers offers={w.market.offers} disabled={disabled} act={act} />
          <aside>
            <p>{t('shopNotice')}</p>
            <button onClick={() => go('apps.world')}>{t('shopTools')} ↗</button>
            <Contracts contracts={w.market.contracts} />
          </aside>
        </div>
      )}
    </>
  );
}

export function CommercePage(props: CommercePageProps) {
  const t = useWords();
  const { desk, host } = props,
    { w } = desk;
  const term = serviceTerms(w.commerce, w.market.tools);
  if (host === 'ads.world' || host === 'creators.world') return <PromotionsPage {...props} />;
  const jobs = host === 'job.world',
    code = host === 'codeharbor.world';
  if (!jobs && !code && host !== 'apps.world')
    return commerceHosts(w).includes(host) ? (
      <HostingPage {...props} />
    ) : (
      <div className="ws-store">{t('shopExpired')}</div>
    );
  return (
    <main className="lw-market ws-store">
      <header>
        <img
          src={picture('icons/' + (jobs ? 'mail' : code ? 'market' : 'tools') + '.svg')}
          alt=""
        />
        <div>
          <small>{host}</small>
          <h2>
            {t(jobs ? (desk.roster ? 'staffJobs' : 'netJobs') : code ? 'netCode' : 'netSoftware')}
          </h2>
        </div>
        <div>
          <strong>{t('shopPaid', { amount: money(w.cash - w.market.held) })}</strong>
          <small>{t('shopCost', { amount: money(term.cost), days: term.days })}</small>
        </div>
      </header>
      {jobs ? <Jobs {...props} /> : code ? <Repository {...desk} /> : <Store {...props} />}
    </main>
  );
}
