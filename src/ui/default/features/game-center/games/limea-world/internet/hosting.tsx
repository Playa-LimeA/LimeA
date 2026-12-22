import { useRef, useState } from 'react';
import { ArrowUpRight, Globe, Upload } from 'lucide-react';
import { listed } from '../../../../../../../shared/games/limea-world/commerce';
import {
  bodyLimit,
  defaultHost,
  domainLimit,
  domainQuote,
  domainRates,
  hostedSites,
  hostingCapacity,
  hostingPlans,
  invalidCopy,
  revisionLimit,
  titleLimit,
  type DomainLease,
  type Edition,
  type HostingCommand,
  type HostingPlan,
} from '../../../../../../../shared/games/limea-world/hosting';
import { lastDay, type Project } from '../../../../../../../shared/games/limea-world/world';
import { Brand, money, useWords } from '../panels';
import { picture } from '../pack';
import type { CommercePageProps } from './commerce-desk';
import { readHostingCopy } from './hosting-import';
import './hosting.css';

type Panel = Pick<CommercePageProps, 'desk' | 'go'> & {
  send: (action: HostingCommand['action']) => void;
};

export function HostingPage({ desk, host, go }: CommercePageProps) {
  const t = useWords();
  const w = desk.w;
  const [notice, setNotice] = useState('');
  const names = host === 'names.world';
  if (!names && host !== 'cloud.world') return <Website desk={desk} host={host} go={go} />;
  const send: Panel['send'] = (action) => {
    setNotice('');
    void desk.act({ kind: 'hosting', action }).then((ok) => {
      if (!ok) setNotice(t('hostFailure'));
    });
  };
  return (
    <main className="wn-hosting">
      <header>
        <img src={picture('icons/' + (names ? 'world' : 'studio') + '.svg')} alt="" />
        <div>
          <h1>{t(names ? 'hostNames' : 'hostCloud')}</h1>
          <small>{t('hostWallet', { day: w.day, cash: money(w.cash - w.market.held) })}</small>
        </div>
        <button onClick={() => go(names ? 'cloud.world' : 'names.world')}>
          {t(names ? 'hostManage' : 'hostDomains')} <ArrowUpRight size={15} />
        </button>
      </header>
      {notice && <p role="alert">{notice}</p>}
      <fieldset disabled={desk.disabled || w.closed}>
        {names ? (
          <Names desk={desk} go={go} send={send} />
        ) : (
          <Cloud desk={desk} go={go} send={send} />
        )}
      </fieldset>
    </main>
  );
}

function Names({ desk: { w }, go, send }: Panel) {
  const t = useWords();
  const h = w.commerce.hosting;
  const [input, setInput] = useState('');
  const query = useRef<HTMLInputElement>(null);
  const quote = domainQuote(h, input);
  function changeSuffix(suffix: string) {
    const name = input.trim().split(/[.。．｡]/)[0] ?? '';
    setInput(name + '.' + suffix);
    if (!name)
      requestAnimationFrame(() => {
        query.current?.focus();
        query.current?.setSelectionRange(0, 0);
      });
  }
  return (
    <>
      <section>
        <h2>{t('hostNamePrompt')}</h2>
        <p>{t('hostNameRules', { host: defaultHost })}</p>
        <label className="wh-query">
          <Globe size={18} />
          <input
            data-domain-input
            ref={query}
            aria-label={t('hostCheck')}
            value={input}
            placeholder={t('hostExample')}
            maxLength={96}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        {input.trim() && (
          <div className="wh-quote" aria-live="polite">
            {!quote ? (
              t('hostInvalid')
            ) : h.domains.some((d) => d.host === quote.host) ? (
              t('hostYours', { host: quote.host })
            ) : quote.taken ? (
              t('hostTaken', { host: quote.host })
            ) : (
              <>
                <div>
                  <strong>{quote.host}</strong> · {t('hostFirst', { price: money(quote.price) })}
                  <p>
                    {t('hostQuote', {
                      day: w.day + 7,
                      fee: money(quote.renewal),
                      total: money(quote.price + quote.renewal * 3),
                    })}
                  </p>
                </div>
                <button
                  className="wh-action"
                  data-hosting="register"
                  disabled={h.domains.length >= domainLimit || w.cash - w.market.held < quote.price}
                  onClick={() => send({ op: 'register', host: quote.host, price: quote.price })}
                >
                  {h.domains.length >= domainLimit
                    ? t('hostMax')
                    : t('hostRegister', { price: money(quote.price) })}
                </button>
              </>
            )}
          </div>
        )}
        <details open={!h.domains.length}>
          <summary>{t('hostSuffix')}</summary>
          <div className="wh-suffixes">
            {Object.keys(domainRates).map((suffix) => {
              const q = domainQuote(h, 'sample.' + suffix)!;
              return (
                <button key={suffix} onClick={() => changeSuffix(suffix)}>
                  <b>.{suffix}</b>
                  <small>
                    {money(q.price)} / {money(q.renewal)}
                  </small>
                </button>
              );
            })}
          </div>
        </details>
      </section>
      <section>
        <h2>
          {t('hostOwned')}{' '}
          <small>
            {h.domains.length} / {domainLimit}
          </small>
        </h2>
        <p>{t('hostGrace')}</p>
        {h.domains.map((d) => {
          const fee = domainQuote(h, d.host)!.renewal;
          const left = d.until - w.day;
          const linked = w.commerce.promotions.campaigns.filter(
            (c) => c.placement.lease === d.lease && !c.stopped && c.end >= w.day,
          );
          return (
            <article key={d.lease} data-domain-lease={d.lease}>
              <div className="wh-row">
                <button
                  disabled={left <= 0 || !hostingCapacity(h, w.day) || !h.live.length}
                  onClick={() => go(d.host)}
                >
                  {d.host} <ArrowUpRight size={15} />
                </button>
                <span>
                  {left > 0
                    ? t('hostExpires', { day: d.until })
                    : t('hostRelease', { day: d.until + 2 })}
                </span>
                {d.until <= lastDay && (
                  <button
                    data-hosting="renew"
                    disabled={w.cash - w.market.held < fee}
                    onClick={() => send({ op: 'renew', lease: d.lease, price: fee })}
                  >
                    {t('hostRenew')} · {money(fee)}
                  </button>
                )}
              </div>
              {left <= 2 && (
                <p className="wh-warning">
                  {t(left > 0 ? 'hostSoon' : 'hostStopped')} ·{' '}
                  {t('hostLinks', { links: linked.length })}
                </p>
              )}
              {d.policy && (
                <p>
                  {t('hostAuto', {
                    times: d.policy.count,
                    cap: money(d.policy.cap),
                    floor: money(d.policy.floor),
                  })}
                </p>
              )}
              {((left > 0 && d.until <= lastDay) || d.policy) && (
                <Automatic
                  key={d.policy?.count}
                  d={d}
                  fee={fee}
                  send={send}
                  available={left > 0 && d.until <= lastDay}
                />
              )}
            </article>
          );
        })}
      </section>
    </>
  );
}

function Automatic({
  d,
  fee,
  send,
  available,
}: {
  d: DomainLease;
  fee: number;
  send: Panel['send'];
  available: boolean;
}) {
  const t = useWords();
  const [count, times] = useState(d.policy?.count ?? 1);
  const [cap, limit] = useState(d.policy?.cap ?? fee);
  const [floor, reserve] = useState(d.policy?.floor ?? 1000);
  const save = (n: number) =>
    send({
      op: 'automatic',
      lease: d.lease,
      policy: { count: n, cap: n ? cap : 0, floor: n ? floor : 0 },
    });
  return (
    <details>
      <summary>{t('hostSetAuto')}</summary>
      <p>{t('hostAutoRules')}</p>
      <form
        className="wh-row"
        onSubmit={(e) => {
          e.preventDefault();
          save(count);
        }}
      >
        {available && (
          <>
            <label>
              {t('hostTimes')}
              <input
                type="number"
                required
                min={1}
                max={4}
                value={count}
                onChange={(e) => times(Number(e.target.value))}
              />
            </label>
            <label>
              {t('hostCap')}
              <input
                type="number"
                required
                min={0}
                max={999}
                value={cap}
                onChange={(e) => limit(Number(e.target.value))}
              />
            </label>
            <label>
              {t('hostFloor')}
              <input
                type="number"
                required
                min={0}
                max={1000000}
                value={floor}
                onChange={(e) => reserve(Number(e.target.value))}
              />
            </label>
            <button data-hosting="automatic" className="wh-action" type="submit">
              {t('hostApprove')}
            </button>
          </>
        )}
        {d.policy && (
          <button type="button" onClick={() => save(0)}>
            {t('hostRevoke')}
          </button>
        )}
      </form>
    </details>
  );
}

function Cloud({ desk: { w }, go, send }: Panel) {
  const t = useWords();
  const h = w.commerce.hosting;
  const products = listed(w);
  const [selected, select] = useState<number>();
  const product = products.find((p) => p.id === selected) ?? products[0];
  const live = h.live.find((p) => p.project === product?.id);
  const active = hostingCapacity(h, w.day) > 0;
  const last = w.commerce.promotions.traffic.at(-1);
  return (
    <>
      <section>
        <div className="wh-row">
          <div>
            <h2>
              {w.company} · {t('hostWebsite')}
            </h2>
            <p>
              {defaultHost} ·{' '}
              {t('hostBound', { domains: h.domains.filter((d) => w.day < d.until).length })}
            </p>
          </div>
          <button
            data-hosting="open"
            disabled={!active || !h.live.length}
            onClick={() => go(defaultHost)}
          >
            {t('hostOpen')} <ArrowUpRight size={15} />
          </button>
        </div>
        {!active && <p className="wh-warning">{t('hostOffline')}</p>}
        {last && (
          <p>
            {t('hostTraffic', {
              day: last.day,
              visits: last.visits,
              blocked: last.blocked,
              trials: last.trials,
              attempts: last.attempts,
            })}
          </p>
        )}
        <div className="wh-plans">
          {(Object.keys(hostingPlans) as HostingPlan[]).map((id) => {
            const p = hostingPlans[id],
              current = id === h.plan;
            const canRenew = id !== 'free' && h.until <= lastDay;
            return (
              <div key={id} className={current ? 'wh-current' : ''}>
                <h3>
                  {p.name}{' '}
                  <small>{p.cost ? t('hostFee', { amount: money(p.cost) }) : t('hostFree')}</small>
                </h3>
                <p>{t('hostCapacity', { visits: p.visits, trials: p.trials })}</p>
                <button
                  data-hosting-plan={id}
                  disabled={(current && !canRenew) || w.cash - w.market.held < p.cost}
                  onClick={() => send({ op: 'plan', plan: id, price: p.cost })}
                >
                  {current
                    ? id === 'free'
                      ? t('hostCurrent')
                      : (active ? t('hostExpires', { day: h.until }) : t('hostExpired')) +
                        (canRenew ? ' · ' + t('hostRenew') : '')
                    : t('hostSwitch', { name: p.name })}
                </button>
              </div>
            );
          })}
        </div>
        <small>{t('hostTerms')}</small>
      </section>
      <section>
        <div className="wh-row">
          <h2>
            {t('hostPage')}{' '}
            <small>{t('hostVersions', { published: h.versions.length, max: revisionLimit })}</small>
          </h2>
          {product && (
            <select
              aria-label={t('hostSelect')}
              value={product.id}
              onChange={(e) => select(Number(e.target.value))}
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          )}
        </div>
        {product ? (
          <Editor
            key={product.id + '-' + live?.version}
            live={h.versions.find((v) => v.version === live?.version)}
            p={product}
            send={send}
            full={h.versions.length >= revisionLimit}
          />
        ) : (
          <p>{t('hostEmpty')}</p>
        )}
      </section>
      {!!h.versions.length && (
        <section>
          <h2>{t('hostHistory')}</h2>
          <p>{t('hostHistoryNote')}</p>
          {h.versions
            .slice()
            .reverse()
            .map((v) => {
              const current = h.live.find((l) => l.version === v.version);
              return (
                <article key={v.version} className="wh-row">
                  <details>
                    <summary>
                      V{v.version} · {v.title} <small>{t('hostDay', { day: v.day })}</small>
                    </summary>
                    <p className="wh-copy">{v.body}</p>
                  </details>
                  {current ? (
                    <button
                      data-hosting="unpublish"
                      onClick={() => send({ op: 'unpublish', project: v.project })}
                    >
                      {t('hostWithdraw')}
                    </button>
                  ) : (
                    <button
                      data-hosting="restore"
                      disabled={!products.some((p) => p.id === v.project)}
                      onClick={() => send({ op: 'restore', version: v.version })}
                    >
                      {t('hostRestore')}
                    </button>
                  )}
                </article>
              );
            })}
        </section>
      )}
    </>
  );
}

function Editor({
  p,
  live,
  full,
  send,
}: {
  p: Project;
  live: Edition | undefined;
  full: boolean;
  send: Panel['send'];
}) {
  const t = useWords();
  const [title, setTitle] = useState(live?.title ?? p.title.slice(0, titleLimit));
  const [body, setBody] = useState(live?.body ?? p.description.slice(0, bodyLimit));
  const [loading, setLoading] = useState(false);
  const [note, message] = useState('');
  const bad = invalidCopy(title) || invalidCopy(body);
  async function read(file: File, owner: Document) {
    setLoading(true);
    try {
      const result = await readHostingCopy(file, owner);
      if (result.title) setTitle(result.title);
      setBody(result.body);
      message(t(result.truncated ? 'hostClipped' : 'hostExtracted'));
    } catch {
      message(t('hostFileError'));
    } finally {
      setLoading(false);
    }
  }
  return (
    <fieldset disabled={loading} className="wh-editor">
      <div>
        <label>
          {t('hostTitle')}
          <input
            data-hosting-title
            value={title}
            maxLength={titleLimit}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          {t('hostBody')} · {body.length} / {bodyLimit}
          <textarea
            data-hosting-body
            value={body}
            maxLength={bodyLimit}
            rows={6}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        <div className="wh-row">
          <label className="wh-file">
            <Upload size={15} /> {t('hostImport')}
            <input
              data-hosting="import"
              type="file"
              accept=".html,.htm,.txt"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void read(file, e.target.ownerDocument);
                e.target.value = '';
              }}
            />
          </label>
          <button
            data-hosting="publish"
            className="wh-action"
            disabled={
              bad ||
              full ||
              !title.trim() ||
              !body.trim() ||
              (live?.title === title.trim() && live.body === body.trim())
            }
            onClick={() => send({ op: 'publish', project: p.id, title, body })}
          >
            {t(live ? 'hostUpdate' : 'hostPublish')}
          </button>
        </div>
        <p aria-live="polite">{loading ? t('hostLoading') : note || t('hostDraft')}</p>
        {bad && <p className="wh-warning">{t('hostPrice')}</p>}
      </div>
      <div className="wh-proof">
        <small>{t('hostPreview')}</small>
        <h3>{title}</h3>
        <p className="wh-copy">{body}</p>
        <strong>
          {p.title} · {money(p.price)}
        </strong>
      </div>
    </fieldset>
  );
}

function Website({ desk: { w }, host, go }: CommercePageProps) {
  const t = useWords();
  const software = listed(w);
  const pages = hostedSites(w.commerce.hosting, w.day).filter((page) => page.host === host);
  return (
    <main className="wn-hosting wh-site">
      <header>
        <Brand name={w.company} />
        <div>
          <h1>{w.company}</h1>
          <small>{host}</small>
        </div>
      </header>
      {!pages.length && (
        <section>
          <h2>{t('hostUnreachable')}</h2>
          <p>{t('hostCheckPlan')}</p>
        </section>
      )}
      {pages.map((page) => {
        const product = software.find((p) => p.id === page.project);
        return (
          <section key={page.project} data-product-page={page.project}>
            <small>
              {product?.title ?? t('hostPaused')} · V{page.version}
            </small>
            <h2>{page.title}</h2>
            <p className="wh-copy">{page.body}</p>
            {product && (
              <div className="wh-row">
                <strong>{money(product.price)}</strong>
                <button className="wh-action" onClick={() => go('apps.world')}>
                  {t('hostShop')} <ArrowUpRight size={16} />
                </button>
              </div>
            )}
          </section>
        );
      })}
    </main>
  );
}
