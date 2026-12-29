import { useEffect, useState, type ReactNode } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import type { GameModelSelection } from '../../../../../../shared/contracts/game-center';
import {
  validLimit,
  callSettings,
  defaultSpeechCallLimit,
  maxSpeechCallLimit,
  speechCallLimitSchema,
  type Director,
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
const quotaKeys = ['team', 'world', 'site', 'daily'] as const;
const reviews = {
  software: 'directorSoftware',
  content: 'directorContent',
  consumer: 'directorConsumer',
} as const;
export const workLabels = { ...reviews, order: 'directorOrder', build: 'directorBuild' } as const;
const quotaNames = {
  team: 'directorTeam',
  world: 'directorWorld',
  site: 'directorSite',
  daily: 'directorToday',
} as const;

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
        <small>{client.modelError ? t('directorLoadError') : t('directorCost')}</small>
      )}
    </div>
  );
}

export function parseCallLimit(value: string) {
  const raw = value.trim();
  if (!raw) return null;
  return /^[0-9]+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : NaN;
}

export function CallLimitField({
  value,
  change,
  disabled,
  used = 0,
}: {
  value: string;
  change: (value: string) => void;
  disabled: boolean;
  used?: number;
}) {
  const t = useWords();
  return (
    <label className="lw-call-limit">
      <b>{t('directorTotal')}</b>
      <input
        data-director-limit="total"
        inputMode="numeric"
        placeholder={t('directorUnlimited')}
        value={value}
        disabled={disabled}
        aria-invalid={!validLimit(parseCallLimit(value), used)}
        onChange={(e) => change(e.currentTarget.value)}
      />
    </label>
  );
}

export function useSpeechCallLimit(saved = defaultSpeechCallLimit) {
  const [value, change] = useState(String(saved));
  const limit = parseCallLimit(value) ?? NaN;
  return {
    value,
    change,
    limit,
    valid: speechCallLimitSchema.safeParse(limit).success,
    edited: limit !== saved,
  };
}

export function SpeechCallLimitField({
  speech,
  disabled,
}: {
  speech: ReturnType<typeof useSpeechCallLimit>;
  disabled: boolean;
}) {
  const t = useWords();
  return (
    <>
      <label className="lw-call-limit">
        <b>{t('directorSpeech')}</b>
        <input
          data-director-limit="speech"
          inputMode="numeric"
          value={speech.value}
          disabled={disabled}
          aria-invalid={!speech.valid}
          onChange={(e) => speech.change(e.currentTarget.value)}
        />
      </label>
      <small role={speech.valid ? undefined : 'alert'}>
        {t('directorSpeechHint', { max: maxSpeechCallLimit, n: defaultSpeechCallLimit })}
      </small>
    </>
  );
}

export function ModelSettings({ client, w }: Props) {
  const t = useWords();
  const { director, usage } = w;
  const [model, change] = useState(director?.model ?? null);
  const saved = callSettings(w);
  const speech = useSpeechCallLimit(director?.speechCallLimit);
  const [input, setInput] = useState(() => ({
    total: String(saved.callLimit ?? ''),
    team: String(saved.limits.team ?? ''),
    world: String(saved.limits.world ?? ''),
    site: String(saved.limits.site ?? ''),
    daily: String(saved.limits.daily ?? ''),
  }));
  const callLimit = parseCallLimit(input.total);
  const limits = { ...saved.limits };
  for (const name of quotaKeys) limits[name] = parseCallLimit(input[name]);
  const used = (name: (typeof quotaKeys)[number]) =>
    usage?.[name === 'daily' ? 'today' : name] ?? 0;
  const valid =
    validLimit(callLimit, w.calls) &&
    quotaKeys.every((name) => validLimit(limits[name], used(name)));
  const edited =
    speech.edited ||
    callLimit !== saved.callLimit ||
    modelKey(model) !== modelKey(director?.model ?? null) ||
    quotaKeys.some((name) => limits[name] !== saved.limits[name]);
  const locked = w.closed || client.busy || !!(w.task && !w.task.failed);
  const limited = Object.values(input).some((value) => value !== '');
  return (
    <section className="lw-director-settings" data-director="">
      <div>
        <h3>
          <img src={worldIcon} width="34" alt="" />
          {t(director ? 'directorTitle' : 'directorSettings')}
        </h3>
        {director && (
          <>
            <WorldModelPicker
              client={client}
              model={model}
              change={change}
              label={director.label}
              disabled={locked}
            />
            <small>{t('directorScope')}</small>
          </>
        )}
        <CallLimitField
          value={input.total}
          change={(total) => setInput({ ...input, total })}
          disabled={locked}
          used={w.calls}
        />
        <small>{t('directorHint')}</small>
        {director && <SpeechCallLimitField speech={speech} disabled={locked} />}
      </div>
      <div>
        {director && (
          <div className="lw-director-quotas">
            {quotaKeys.map((name) => (
              <label key={name}>
                <b>{t(quotaNames[name])}</b>
                <small>{t('directorUsed', { n: used(name) })}</small>
                <input
                  data-director-limit={name}
                  type="text"
                  inputMode="numeric"
                  aria-label={t(quotaNames[name])}
                  aria-invalid={!validLimit(limits[name], used(name))}
                  disabled={locked}
                  placeholder={t('directorUnlimited')}
                  value={input[name]}
                  onChange={(e) => setInput({ ...input, [name]: e.currentTarget.value })}
                />
              </label>
            ))}
          </div>
        )}
        {!valid && <small role="alert">{t('directorInvalid')}</small>}
        <div className="lw-between lw-limit-actions">
          <b aria-live="polite">{t('calls', { n: w.calls })}</b>
          <div className="lw-line">
            {limited && !locked && (
              <button
                data-director-reset=""
                onClick={() => setInput({ total: '', team: '', world: '', site: '', daily: '' })}
              >
                {t('directorReset')}
              </button>
            )}
            <button
              data-director-save=""
              className="lw-primary"
              disabled={locked || !edited || !valid || !speech.valid}
              onClick={() =>
                void client.act(
                  director
                    ? { kind: 'director', model, limits, callLimit, speechCallLimit: speech.limit }
                    : { kind: 'call-limit', callLimit },
                )
              }
            >
              <Check size={15} />
              {t('directorSave')}
            </button>
          </div>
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
