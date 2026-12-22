import { useState } from 'react';
import { Check, Pause, Play } from 'lucide-react';
import {
  licensePrice,
  type MarketContract,
  type MarketOffer,
} from '../../../../../../shared/games/limea-world/market';
import {
  canPauseListing,
  offerRole,
  type Project,
  type World,
} from '../../../../../../shared/games/limea-world/world';
import type { Client } from './client';
import { money, useWords } from './panels';
import { picture } from './pack';

const projectsIcon = picture('icons/projects.svg');
const offersIcon = picture('icons/mail.svg');
const toolsIcon = picture('icons/tools.svg');
type Trade = { act: Client['act']; disabled: boolean };

function Bid({ offer, disabled, act }: Trade & { offer: MarketOffer }) {
  const t = useWords();
  const [quote, setQuote] = useState(String(offer.bid ?? offer.budget));
  const amount = Number(quote);
  const minimum = Math.ceil(offer.budget / 2);
  const range = t('marketRange', { min: money(minimum), max: money(offer.budget) });
  const valid = /^\d+$/.test(quote) && amount >= minimum && amount <= offer.budget;
  const blocked = offer.blocked;
  const submit = (value: number) => void act({ kind: 'bid', offer: offer.id, amount: value });
  const ready = !disabled && !blocked && valid && amount !== offer.bid;
  return (
    <article data-market-offer={offer.id}>
      <div className="lw-line">
        <strong>{offer.title}</strong>
        <small>{t(offer.kind === 'service' ? 'marketService' : 'marketSponsor')}</small>
        <b className="lw-market-end">{t('marketDeadline', { n: offer.deadline })}</b>
      </div>
      <small>
        {t(offerRole(offer.kind))} · {t('days', { n: offer.days })} ·{' '}
        {t('marketCost', { amount: money(offer.cost) })}
      </small>
      <form
        className="lw-line"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) submit(amount);
        }}
      >
        <label>
          {t('marketQuote')}
          <input
            type="number"
            inputMode="numeric"
            min={minimum}
            max={offer.budget}
            title={range}
            aria-invalid={!valid}
            disabled={disabled || !!blocked}
            value={quote}
            onChange={(event) => setQuote(event.target.value)}
          />
        </label>
        <button type="submit" className="lw-primary" data-action="bid" disabled={!ready}>
          {t(offer.bid ? 'marketRebid' : 'marketBid')}
        </button>
        {offer.bid !== undefined && (
          <button
            type="button"
            data-action="withdraw"
            disabled={disabled}
            onClick={() => submit(0)}
          >
            {t('marketWithdraw')}
          </button>
        )}
      </form>
      <small className={!valid ? 'lw-debit' : undefined}>{range}</small>
      {offer.bid !== undefined && (
        <b role="status" className="lw-credit">
          {t('marketBidAt', { amount: money(offer.bid) })}
        </b>
      )}
      {blocked && (
        <small className="lw-debit">
          {t(
            blocked === 'busy' ? 'marketBusy' : blocked === 'content' ? 'marketContent' : 'noMoney',
          )}
        </small>
      )}
    </article>
  );
}

export function Offers({ offers, ...trade }: Trade & { offers: MarketOffer[] }) {
  const t = useWords();
  return (
    <section className="lw-market-sheet">
      <h3>
        <img src={offersIcon} alt="" />
        {t('marketOffers')}
      </h3>
      {offers.length > 0 && <small>{t('marketBidHint')}</small>}
      {offers.length ? (
        offers.map((offer) => <Bid key={offer.id + '/' + offer.bid} offer={offer} {...trade} />)
      ) : (
        <p>{t('marketNoOffers')}</p>
      )}
    </section>
  );
}

export function License({ owned, cash, disabled, act }: Trade & { owned: boolean; cash: number }) {
  const t = useWords();
  return (
    <section className="lw-market-sheet lw-market-license">
      <h3>
        <img src={toolsIcon} alt="" />
        {t('marketLicense')}
      </h3>
      <p>{t('marketLicenseHint')}</p>
      {owned ? (
        <b role="status" className="lw-line lw-credit">
          <Check size={16} />
          {t('marketOwned')}
        </b>
      ) : (
        <>
          <button
            data-action="buy-license"
            disabled={disabled || cash < licensePrice}
            onClick={() => void act({ kind: 'buy-license' })}
          >
            {t('marketBuy', { amount: money(licensePrice) })}
          </button>
          {cash < licensePrice && <small className="lw-debit">{t('noMoney')}</small>}
        </>
      )}
    </section>
  );
}

function Listing({
  project,
  paused,
  keepLive,
  act,
  disabled,
}: Trade & { project: Project; paused: boolean; keepLive: boolean }) {
  const t = useWords();
  const [draft, setDraft] = useState(String(project.price));
  const product = project.kind === 'product';
  const valid = /^\d+$/.test(draft) && Number(draft) >= 1 && Number(draft) <= 999;
  const canPrice = !disabled && valid && Number(draft) !== project.price;
  const change = (pause: boolean, price: number) =>
    void act({ kind: 'list', project: project.id, paused: pause, price: product ? price : 0 });
  return (
    <article data-market-project={project.id}>
      <div className="lw-line">
        <strong>{project.title}</strong>
        <small>{product ? money(project.price) : t('content')}</small>
        {paused && <b className="lw-market-end">{t('marketPaused')}</b>}
      </div>
      <form
        className="lw-line"
        onSubmit={(event) => {
          event.preventDefault();
          if (canPrice) change(paused, Number(draft));
        }}
      >
        {product && (
          <>
            <label>
              {t('projectPrice')}
              <input
                type="number"
                inputMode="numeric"
                min="1"
                max="999"
                title={t('marketPriceHint')}
                aria-invalid={!valid}
                disabled={disabled}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            <button type="submit" data-action="list" disabled={!canPrice}>
              {t('marketReprice')}
            </button>
          </>
        )}
        <button
          type="button"
          disabled={disabled || keepLive}
          data-action="pause-sales"
          onClick={() => change(!paused, project.price)}
        >
          {paused ? <Play size={13} /> : <Pause size={13} />}
          {t(
            product
              ? paused
                ? 'marketResume'
                : 'marketPause'
              : paused
                ? 'marketPublish'
                : 'marketHide',
          )}
        </button>
      </form>
      {product && !valid && <small className="lw-debit">{t('marketPriceHint')}</small>}
      {keepLive && <small>{t('marketKeepContent')}</small>}
    </article>
  );
}

export function Listings({ w, ...trade }: Trade & { w: World }) {
  const t = useWords();
  const sold = w.projects.filter((p) => p.status === 'sold');
  return (
    <section className="lw-market-sheet">
      <h3>
        <img src={projectsIcon} alt="" />
        {t('marketListings')}
      </h3>
      {sold.length ? (
        sold.map((p) => (
          <Listing
            key={p.id + '/' + p.price}
            project={p}
            paused={w.market?.paused.includes(p.id) ?? false}
            keepLive={!canPauseListing(w, p)}
            {...trade}
          />
        ))
      ) : (
        <p>{t('marketNoListings')}</p>
      )}
    </section>
  );
}

export function Contracts({ contracts }: { contracts: MarketContract[] }) {
  const t = useWords();
  if (!contracts.length) return null;
  return (
    <section className="lw-market-sheet">
      <h3>{t('marketContracts')}</h3>
      {contracts
        .slice()
        .reverse()
        .map((c) => (
          <article key={c.id}>
            <div className="lw-line">
              <strong>{c.title}</strong>
              <b>{money(c.amount)}</b>
              <b className="lw-market-end">
                {t(
                  c.status === 'working'
                    ? 'marketWorking'
                    : c.status === 'paid'
                      ? 'marketPaid'
                      : 'marketLost',
                )}
              </b>
            </div>
            {c.status !== 'lost' && (
              <small>
                {t('marketContractDue', { n: c.due })} ·{' '}
                {t('marketCost', { amount: money(c.cost) })}
              </small>
            )}
          </article>
        ))}
    </section>
  );
}
