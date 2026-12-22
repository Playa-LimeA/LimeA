import { useEffect, useState, type ReactNode } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import type { GameModelSelection } from '../../../../../../shared/contracts/game-center';
import {
  dailyReviews,
  totalCalls,
  type Director,
  type Quota,
} from '../../../../../../shared/games/limea-world/director';
import {
  judgementImpact,
  type Judgement,
} from '../../../../../../shared/games/limea-world/judgements';
import type { Client } from './client';
import { money, type Props, useWords } from './panels';
import { DelegationArchive } from './delegation';
import { picture } from './pack';
import './director.css';

const worldIcon = picture('icons/news.svg');
const quotaKeys = ['team', 'world', 'site'] as const;
const reviews = {
  software: 'directorSoftware',
  content: 'directorContent',
  consumer: 'directorConsumer',
} as const;
export const workLabels = { ...reviews, order: 'directorOrder', build: 'directorBuild' } as const;
const quotaNames = { team: 'directorTeam', world: 'directorWorld', site: 'directorSite' } as const;

function modelKey(model: GameModelSelection | null) {
  return model ? JSON.stringify([model.profileId, model.offeringId]) : '';
}

// 世界岗位共享一个独立选择，不覆盖角色卡绑定。每次回到设置都读最新的可选档案。
export function WorldModelPicker({
  client,
  model,
  change,
  disabled,
  label,
}: {
  client: Client;
  model: GameModelSelection | null;
  change: (model: GameModelSelection | null) => void;
  disabled?: boolean;
  label?: string;
}) {
  const t = useWords();
  const { refreshModels, profiles } = client;
  useEffect(() => {
    void refreshModels();
  }, [refreshModels]);
  const value = modelKey(model);
  const available =
    !model ||
    profiles.some(
      (p) =>
        p.profileId === model.profileId && p.models.some((m) => m.offeringId === model.offeringId),
    );
  return (
    <div className="lw-model-picker">
      <label>
        {t('directorModel')}
        <select
          data-world-model=""
          aria-label={t('directorModel')}
          value={value}
          disabled={disabled || client.busy}
          onChange={(event) => {
            const key = event.currentTarget.value;
            if (!key) return change(null);
            for (const { profileId, models } of profiles) {
              const option = models.find(
                ({ offeringId }) => modelKey({ profileId, offeringId }) === key,
              );
              if (option) return change({ profileId, offeringId: option.offeringId });
            }
          }}
        >
          <option value="">{t('emptyCard')}</option>
          {!available && (
            <option value={value} disabled>
              {label || model?.offeringId} · {t('directorMissing')}
            </option>
          )}
          {profiles.map(
            ({ profileId, name, models }) =>
              models.length > 0 && (
                <optgroup key={profileId} label={name}>
                  {models.map(({ offeringId, label }) => (
                    <option key={offeringId} value={modelKey({ profileId, offeringId })}>
                      {name} · {label}
                    </option>
                  ))}
                </optgroup>
              ),
          )}
        </select>
      </label>
      <button
        type="button"
        disabled={client.busy}
        title={t('directorRefresh')}
        aria-label={t('directorRefresh')}
        onClick={() => void refreshModels()}
      >
        <RefreshCw size={15} />
      </button>
      {(model || client.modelError) && (
        <small>
          {client.modelError ? t('directorLoadError') : t('directorCost', { n: dailyReviews })}
        </small>
      )}
    </div>
  );
}

function Settings({ client, w, director }: { director: Director } & Props) {
  const t = useWords();
  const { usage } = w;
  const [model, change] = useState(director.model);
  const [input, setInput] = useState<Partial<Record<keyof Quota, string>>>({});
  const limits = { ...director.limits };
  for (const name of quotaKeys)
    if (input[name] !== undefined) limits[name] = input[name] === '' ? NaN : Number(input[name]);
  const total = limits.team + limits.world + limits.site;
  const valid =
    total === totalCalls &&
    quotaKeys.every(
      (name) => Number.isInteger(limits[name]) && limits[name] >= (usage?.[name] ?? 0),
    );
  const edited =
    modelKey(model) !== modelKey(director.model) ||
    quotaKeys.some((name) => limits[name] !== director.limits[name]);
  const locked = w.closed || client.busy || !!(w.task && !w.task.failed);
  return (
    <section className="lw-director-settings" data-director="">
      <div>
        <h3>
          <img src={worldIcon} width="34" alt="" />
          {t('directorTitle')}
        </h3>
        <WorldModelPicker
          client={client}
          model={model}
          change={change}
          label={director.label}
          disabled={locked}
        />
        <small>{t('directorScope')}</small>
      </div>
      <div>
        <div className="lw-director-quotas">
          {quotaKeys.map((name) => {
            const used = usage?.[name] ?? 0;
            const max = director.limits[name];
            return (
              <label key={name}>
                <b>{t(quotaNames[name])}</b>
                <small>{t('directorUsed', { n: used, max })}</small>
                <progress value={used} max={max || 1} />
                <input
                  data-director-limit={name}
                  type="number"
                  aria-label={t(quotaNames[name])}
                  disabled={locked}
                  min={used}
                  max={totalCalls}
                  value={input[name] ?? max}
                  onChange={(e) => setInput({ ...input, [name]: e.currentTarget.value })}
                />
              </label>
            );
          })}
        </div>
        <div className="lw-between">
          <div aria-live="polite">
            <b>{t('calls', { n: w.calls })}</b>
            <small>{t('directorToday', { n: usage?.today ?? 0, max: dailyReviews })}</small>
            {!valid && (
              <small role="alert">
                {t('directorInvalid', { n: Number.isFinite(total) ? total : '—', max: totalCalls })}
              </small>
            )}
          </div>
          <button
            data-director-save=""
            className="lw-primary"
            disabled={locked || !edited || !valid}
            onClick={() => void client.act({ kind: 'director', model, limits })}
          >
            <Check size={15} />
            {t('directorSave')}
          </button>
        </div>
      </div>
    </section>
  );
}

function reviewStatus(w: Props['w'], item: Judgement, latest: Map<number, Judgement>) {
  if (w.closed || w.day > item.until) return 'directorExpired';
  const project = w.projects.find((p) => p.id === item.project);
  if (
    latest.get(item.project) !== item ||
    !project ||
    project.title !== item.title ||
    (item.role !== 'content' && project.price !== item.price)
  )
    return 'directorChanged';
  if (w.market?.paused.includes(item.project)) return 'directorPaused';
  return null;
}

function Review({ item, status }: { item: Judgement; status: ReturnType<typeof reviewStatus> }) {
  const t = useWords();
  const delta = item.level * judgementImpact[item.role];
  const impact = t(item.role === 'content' ? 'directorViewing' : 'directorDemand', {
    n: delta > 0 ? '+' + delta : delta,
  });
  return (
    <article
      data-judgement={item.role}
      data-review-state={status ?? undefined}
      className="lw-review"
    >
      <div className="lw-line">
        <small>{t('day', { n: item.day })}</small>
        <b>{t(reviews[item.role])}</b>
        <span>
          {item.title}
          {item.role !== 'content' && ' · ' + money(item.price)}
        </span>
        <strong data-level={status ? undefined : item.level}>
          {status ? t(status) : delta ? impact : t('directorNeutral')}
        </strong>
      </div>
      <p>{item.reason}</p>
      <details>
        <summary>
          {t('directorEvidence', { n: item.evidence.length })} ·{' '}
          {t(item.source === 'model' ? 'directorModel' : 'local')} ·{' '}
          {t('directorUntil', { n: item.until })}
        </summary>
        {status && (
          <p>
            <b>{t('directorPast')}</b> {delta ? impact : t('directorNeutral')}
          </p>
        )}
        <p>
          <b>{t('directorTrigger')}</b> {item.trigger} · {item.audience}
        </p>
        <ul>
          {item.evidence.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
        <p>
          <b>{t('directorReview')}</b> {item.review}
        </p>
      </details>
    </article>
  );
}

export function DirectorDesk({
  client,
  w,
  director,
  children,
}: Props & { director: Director; children: ReactNode }) {
  const t = useWords();
  const [tab, select] = useState<'directorReviews' | 'directorTickets' | 'directorLog'>(
    'directorReviews',
  );
  const latest = new Map(director.judgements.map((item) => [item.project, item]));
  return (
    <>
      <Settings
        key={JSON.stringify([director.model, director.limits])}
        client={client}
        w={w}
        director={director}
      />
      <div className="lw-line lw-director-tabs">
        {(['directorReviews', 'directorTickets', 'directorLog'] as const).map((name) => (
          <button
            data-director-tab={name}
            key={name}
            aria-pressed={tab === name}
            onClick={() => select(name)}
          >
            {t(name)}
          </button>
        ))}
      </div>
      {tab === 'directorReviews' &&
        (director.judgements.length ? (
          director.judgements
            .slice()
            .reverse()
            .map((item, index) => (
              <Review
                key={director.judgements.length - index + '-' + item.key}
                item={item}
                status={reviewStatus(w, item, latest)}
              />
            ))
        ) : (
          <p>{t('directorNoReports')}</p>
        ))}
      {tab === 'directorTickets' && <DelegationArchive client={client} w={w} />}
      {tab === 'directorLog' && children}
    </>
  );
}
