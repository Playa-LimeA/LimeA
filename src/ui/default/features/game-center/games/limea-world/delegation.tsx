import { ClipboardCheck, FileText } from 'lucide-react';
import {
  canPublishDraft,
  canReviseDraft,
  type Draft,
  type Ticket,
} from '../../../../../../shared/games/limea-world/delegation';
import { listed } from '../../../../../../shared/games/limea-world/commerce';
import { domainQuote, domainLimit } from '../../../../../../shared/games/limea-world/hosting';
import { licensePrice } from '../../../../../../shared/games/limea-world/market';
import { creators } from '../../../../../../shared/games/limea-world/promotions';
import { canPropose, type WorldView } from '../../../../../../shared/games/limea-world/world';
import { money, type Props, useWords } from './panels';
import { colleague } from './handoffs';
import './delegation.css';

const statuses = {
  pending: 'orderPending',
  authorized: 'orderAuthorized',
  done: 'orderDone',
  revoked: 'orderRevoked',
  expired: 'orderExpired',
  failed: 'orderFailed',
} as const;
type PickPrompt = (text: string) => void;
const researchRequests = {
  assistant: '帮我比较 .com 和 .top，连续用两期哪个便宜？',
  product: '调研竞品和店铺报价，今天有何变化？',
  studio: '查查人才网外包委托',
  growth: '帮我查查博主推广报价',
};

export function OrderPrompts({
  w,
  room,
  pick,
  disabled,
}: {
  w: WorldView;
  room: Ticket['role'];
  pick: PickPrompt;
  disabled: boolean;
}) {
  const t = useWords();
  if (!w.market || !w.commerce) return null;
  const hosting = w.commerce.hosting;
  const target = colleague(w, room);
  const domain = ['qimu.top', 'qimu.shop', 'qimu.site', 'qimu.tech', 'qimu.com']
    .map((name) => domainQuote(hosting, name))
    .find((q) => q && !q.taken);
  const offer = w.market.offers.find(
    (o) => o.bid === undefined && !o.blocked && o.deadline >= w.day,
  );
  const product = listed({ projects: w.projects, market: w.market }).at(-1);
  const keyword = product?.title.match(/[\p{L}\p{N}]{1,6}/u)?.[0] ?? '合影';
  // 本地经营指令按中文解析，保留可编辑的中文示例。只填到输入框，不代玩家发送。
  return (
    <div className="lw-order-prompts">
      <small>{t('orderExamplesHint')}</small>
      <div className="lw-line">
        {target && (
          <>
            <button
              disabled={disabled}
              data-handoff-example="consult"
              onClick={() => pick(t('handoffConsultExample', { role: t(target) }))}
            >
              {t('handoffContact')}
            </button>
            {target !== 'assistant' && canPropose(w.projects, w.day) && (
              <button
                disabled={disabled}
                data-handoff-example="proposal"
                onClick={() => pick(t('handoffProposalExample'))}
              >
                {t('handoffRequest')}
              </button>
            )}
          </>
        )}
        <button
          disabled={disabled}
          data-order-example="research"
          onClick={() => pick(researchRequests[room])}
        >
          {t('orderResearch')}
        </button>
        {domain && hosting.domains.length < domainLimit && (
          <button
            disabled={disabled}
            data-order-example="domain"
            onClick={() => pick('帮我花 ' + domain.price + ' 元注册 ' + domain.host)}
          >
            {t('orderDomain')}
          </button>
        )}
        {!w.market.tools && (
          <button
            disabled={disabled}
            data-order-example="license"
            onClick={() => pick('花 ' + licensePrice + ' 元购买批量修图授权')}
          >
            {t('orderLicense')}
          </button>
        )}
        {offer && (
          <button
            disabled={disabled}
            data-order-example="bid"
            onClick={() => pick('以 ' + offer.budget + ' 元投标委托 #' + offer.id)}
          >
            {t('orderBid')}
          </button>
        )}
        {product ? (
          <>
            <button
              disabled={disabled}
              data-order-example="website"
              onClick={() => pick('给项目 #' + product.id + ' 做个官网，先出草稿')}
            >
              {t('orderWebsite')}
            </button>
            <button
              disabled={disabled}
              data-order-example="ad"
              onClick={() =>
                pick(
                  '为项目 #' +
                    product.id +
                    ' 投放搜索广告，关键词「' +
                    keyword +
                    '」，出价 2 元，每天 60 元，总预算 180 元，投到月底',
                )
              }
            >
              {t('orderAd')}
            </button>
            {Object.entries(creators).map(([id, { name, fee, commission, days }]) => (
              <button
                key={id}
                disabled={disabled}
                data-order-example={id}
                onClick={() =>
                  pick(
                    '请' +
                      name +
                      '为《' +
                      product.title +
                      '》推广，制作费 ' +
                      fee +
                      ' 元，成交佣金 ' +
                      commission +
                      '%，档期 ' +
                      days +
                      ' 天，非独家，无额外条款',
                  )
                }
              >
                {t('orderCreator', { name })}
              </button>
            ))}
          </>
        ) : (
          <small>{t('orderNeedProduct')}</small>
        )}
      </div>
    </div>
  );
}

function Byline({ w, item }: { w: WorldView; item: Ticket | Draft }) {
  const t = useWords();
  const member = w.people.find((p) => p.role === item.role);
  return (
    <small>
      {t('day', { n: item.day })} · {member?.name || t(item.role)} ·{' '}
      {t(item.source === 'model' ? 'model' : 'local')}
    </small>
  );
}

function TicketCard({ w, client, item, archived }: Props & { item: Ticket; archived?: boolean }) {
  const t = useWords();
  const { id, status, cap } = item;
  const pending = status === 'pending';
  const active = !w.closed && item.day === w.day && (pending || status === 'authorized');
  const disabled = client.busy || !!w.task;
  return (
    <article className="lw-order" data-ticket={id} data-status={status}>
      <div className="lw-line">
        <ClipboardCheck size={16} />
        <b>{t('orderNumber', { n: id })}</b>
        <Byline w={w} item={item} />
        <strong>{t(statuses[status])}</strong>
      </div>
      <h4>{item.title}</h4>
      <p>{item.summary}</p>
      <details>
        <summary>{t('orderRequest')}</summary>
        <p>{item.request}</p>
      </details>
      <div className="lw-line">
        <b>{t('orderCap', { n: money(cap) })}</b>
        {item.paid !== undefined && <span>{t('orderPaid', { n: money(item.paid) })}</span>}
        {item.held !== undefined && <span>{t('orderHeld', { n: money(item.held) })}</span>}
      </div>
      {archived && item.receipt && <p>{item.receipt}</p>}
      {active && (
        <>
          <small>{t(pending ? 'orderHow' : 'orderWhen')}</small>
          <div className="lw-line">
            {pending && (
              <>
                <button
                  data-delegate="execute"
                  disabled={disabled}
                  onClick={() => void client.act({ kind: 'delegate', action: 'execute', id })}
                >
                  {t('orderExecute')}
                </button>
                <button
                  data-delegate="authorize"
                  disabled={disabled}
                  onClick={() => void client.act({ kind: 'delegate', action: 'authorize', id })}
                >
                  {t('orderAuthorize')}
                </button>
              </>
            )}
            <button
              data-delegate="revoke"
              disabled={disabled}
              onClick={() => void client.act({ kind: 'delegate', action: 'revoke', id })}
            >
              {t(pending ? 'orderDismiss' : 'orderRevoke')}
            </button>
          </div>
        </>
      )}
    </article>
  );
}

function DraftCard({
  w,
  client,
  item,
  pick,
}: Props & { item: Draft; pick?: PickPrompt | undefined }) {
  const t = useWords();
  const { id, project, price, published, baseVersion } = item;
  const product = w.projects.find((p) => p.id === project);
  const ready = canPublishDraft(w, item);
  const editable = pick && canReviseDraft(w, item);
  const disabled = client.busy || !!w.task;
  return (
    <article className="lw-order" data-draft={id}>
      <div className="lw-line">
        <FileText size={16} />
        <b>{t('orderDraft', { n: id })}</b>
        <Byline w={w} item={item} />
        {item.previous && <small>{t('orderPrevious', { n: item.previous })}</small>}
        {published && <strong>{t('orderPublished', { n: published })}</strong>}
      </div>
      <div className="lw-draft-preview">
        <h3>{item.title}</h3>
        <p>{item.body}</p>
        <b>
          {product?.title} · {money(price)}
        </b>
      </div>
      {ready ? (
        <small>{baseVersion ? t('orderOverwrite', { n: baseVersion }) : t('orderNewPage')}</small>
      ) : (
        !published && !w.closed && <small>{t('orderStale')}</small>
      )}
      {(ready || editable) && (
        <div className="lw-line">
          {ready && (
            <button
              data-delegate="publish"
              disabled={disabled}
              onClick={() => void client.act({ kind: 'delegate', action: 'publish', id })}
            >
              {t(baseVersion ? 'hostUpdate' : 'hostPublish')}
            </button>
          )}
          {editable && (
            <button
              data-delegate="revise"
              disabled={disabled}
              onClick={() => pick('把官网草稿 #' + id + ' 改成简洁风格')}
            >
              {t('orderRevise')}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export function ChatReceipt({
  w,
  client,
  message: { ticketId, draftId },
  pick,
}: Props & { message: WorldView['messages'][number]; pick: PickPrompt | undefined }) {
  const ticket = w.delegation?.tickets.find((item) => item.id === ticketId);
  const draft = w.delegation?.drafts.find((item) => item.id === draftId);
  if (ticket) return <TicketCard w={w} client={client} item={ticket} />;
  if (draft) return <DraftCard w={w} client={client} item={draft} pick={pick} />;
  return null;
}

export function DelegationArchive({ client, w }: Props) {
  const t = useWords();
  const { tickets = [], drafts = [] } = w.delegation ?? {};
  if (!tickets.length && !drafts.length) return <p>{t('orderEmpty')}</p>;
  return (
    <>
      {tickets.length > 0 && <h3>{t('orderArchive', { n: tickets.length })}</h3>}
      {tickets
        .slice()
        .reverse()
        .map((item) => (
          <TicketCard key={item.id} client={client} w={w} item={item} archived />
        ))}
      {drafts.length > 0 && <h3>{t('draftArchive', { n: drafts.length })}</h3>}
      {drafts
        .slice()
        .reverse()
        .map((item) => (
          <DraftCard key={item.id} client={client} w={w} item={item} />
        ))}
    </>
  );
}
