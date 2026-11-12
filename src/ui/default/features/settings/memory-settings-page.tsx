import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  MemoryBucket,
  MemoryClassification,
  MemoryEntry,
  MemoryMutation,
  MemoryOverview,
  MemoryProvenanceNode,
  MemorySettingsInput,
} from '../../../../shared/contracts/memory';
import { MEMORY_LIMITS } from '../../../../shared/contracts/memory';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../components/ui/dialog';

type Scope = { kind: MemoryBucket['kind']; scopeKey: string; label: string };
const scopeId = (scope: Pick<Scope, 'kind' | 'scopeKey'>) =>
  JSON.stringify([scope.kind, scope.scopeKey]);
const editableSettings = (
  s: MemoryOverview['settings'],
): Omit<MemorySettingsInput, 'requestKey' | 'expectedRevision'> => ({
  enabled: s.enabled,
  profileEnabled: s.profileEnabled,
  workspaceEnabled: s.workspaceEnabled,
  characterEnabled: s.characterEnabled,
  pluginsEnabled: s.pluginsEnabled,
  modelSelection: s.modelSelection,
});
export function MemorySettingsPage({
  services,
  onOpenSession,
}: {
  services: DesktopApi;
  onOpenSession: (id: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [overview, setOverview] = useState<MemoryOverview>();
  const [settings, setSettings] = useState<ReturnType<typeof editableSettings>>();
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [loadRevision, setLoadRevision] = useState(0);
  const [models, setModels] = useState<{ value: string; label: string }[]>([]);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const cursorLimit = useRef(0);
  const [selected, setSelected] = useState(scopeId({ kind: 'profile', scopeKey: 'global' }));
  const [pending, setPending] = useState(false),
    [message, setMessage] = useState('');
  const [edit, setEdit] = useState<{
    bucket: MemoryBucket;
    entry?: MemoryEntry;
    text: string;
    classification: MemoryClassification;
  }>();
  const [confirmation, setConfirmation] = useState<{
    title: string;
    description: string;
    action: () => Promise<unknown>;
  }>();
  const [sources, setSources] = useState<{
    bucketId: string;
    entry: MemoryEntry;
    nodes: MemoryProvenanceNode[];
    cursor: number | null;
  }>();
  const readOverview = useCallback(async () => {
    const value = await services.memory.getOverview();
    while (value.nextCursor !== null && value.nextCursor <= cursorLimit.current) {
      const page = await services.memory.getOverview({ cursor: value.nextCursor });
      value.buckets.push(...page.buckets);
      value.jobs.push(...page.jobs);
      value.nextCursor = page.nextCursor;
    }
    return value;
  }, [services]);
  const refresh = useCallback(async () => {
    const value = await readOverview();
    setOverview(value);
    return value;
  }, [readOverview]);
  useEffect(() => {
    let active = true;
    setMessage('');
    void Promise.all([
      services.memory.getOverview(),
      services.getModelSettings().catch(() => {
        if (active) setMessage(t('memory.failed'));
        return { profiles: [] };
      }),
      services.getWorkspaces('work').catch(() => {
        if (active) setMessage(t('memory.failed'));
        return { recent: [] };
      }),
      services.characterLibrary({ type: 'list' }).catch(() => {
        if (active) setMessage(t('memory.failed'));
        return [];
      }),
    ])
      .then(([value, model, workspaces, characters]) => {
        if (!active) return;
        setOverview(value);
        setSettings(editableSettings(value.settings));
        setSettingsRevision(value.settings.revision);
        setModels(
          model.profiles.flatMap((p) =>
            p.models.map((m) => ({
              value: JSON.stringify({ profileId: p.profileId, offeringId: m.offeringId }),
              label: `${p.name} · ${m.offeringId}`,
            })),
          ),
        );
        const choices: Scope[] = [
          { kind: 'profile', scopeKey: 'global', label: t('memory.profile') },
          ...workspaces.recent.map((w) => ({
            kind: 'workspace' as const,
            scopeKey: w.workspaceId,
            label: `${t('memory.workspace')} · ${w.root}`,
          })),
          ...characters
            .filter((c) => c.characterId !== 'builtin:blank')
            .map((c) => ({
              kind: 'character' as const,
              scopeKey: c.characterId,
              label: `${t('memory.character')} · ${c.name}`,
            })),
        ];
        for (const b of value.buckets)
          if (!choices.some((s) => scopeId(s) === scopeId(b)))
            choices.push({
              kind: b.kind,
              scopeKey: b.scopeKey,
              label: `${t(`memory.${b.kind}`)} · ${b.scopeKey}`,
            });
        setScopes(choices);
      })
      .catch(() => {
        if (active) setMessage(t('memory.failed'));
      });
    const timer = setInterval(() => {
      if (active)
        void readOverview()
          .then((v) => {
            if (active) setOverview(v);
          })
          .catch(() => {});
    }, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [services, t, readOverview, loadRevision]);
  const act = async (action: () => Promise<unknown>, keepEditor = false) => {
    if (pending) return;
    setPending(true);
    setMessage('');
    try {
      await action();
      await refresh();
      setMessage(t('memory.saved'));
      if (!keepEditor) setEdit(undefined);
      setConfirmation(undefined);
    } catch {
      setMessage(t('memory.failed'));
      await refresh().catch(() => {});
    } finally {
      setPending(false);
    }
  };
  const bucket = overview?.buckets.find((b) => scopeId(b) === selected);
  const mutation = (b: MemoryBucket, op: MemoryMutation['op'], entry?: MemoryEntry) =>
    services.memory.mutate({
      requestKey: crypto.randomUUID(),
      bucketId: b.bucketId,
      expectedVersion: b.version,
      op,
      ...(entry ? { target: { entryId: entry.entryId, revision: entry.revision } } : {}),
    });
  const change = (b: MemoryBucket, op: MemoryMutation['op'], entry?: MemoryEntry) =>
    setConfirmation({
      title: t(
        `memory.${op === 'disable' || op === 'enable' ? 'bucketEnabled' : op === 'delete' ? 'remove' : op}`,
      ),
      description: t('memory.cutoff'),
      action: () => mutation(b, op, entry),
    });
  const showSources = async (b: MemoryBucket, entry: MemoryEntry) => {
    await act(async () => {
      const page = await services.memory.provenance({
        bucketId: b.bucketId,
        entryId: entry.entryId,
        revision: entry.revision,
      });
      setSources({ bucketId: b.bucketId, entry, nodes: page.nodes, cursor: page.nextCursor });
    });
  };
  const used = bucket?.entries.reduce((n, e) => n + [...e.text].length, 0) ?? 0;
  const visibleScopes = [...scopes];
  for (const b of overview?.buckets ?? [])
    if (!visibleScopes.some((s) => scopeId(s) === scopeId(b)))
      visibleScopes.push({
        kind: b.kind,
        scopeKey: b.scopeKey,
        label: `${t(`memory.${b.kind}`)} · ${b.scopeKey}`,
      });
  return (
    <section className="settings-page">
      <div className="settings-page-content space-y-6">
        <header className="settings-page-header">
          <h1>{t('memory.title')}</h1>
          <p className="mt-2 text-muted-foreground">{t('memory.description')}</p>
        </header>
        <p className="text-ui-sm text-muted-foreground">{t('memory.consent')}</p>
        {message && <p role="status">{message}</p>}
        <Button variant="outline" disabled={pending} onClick={() => setLoadRevision((v) => v + 1)}>
          {t('memory.reload')}
        </Button>
        {settings && (
          <div className="settings-preference-group">
            {(
              [
                'enabled',
                'profileEnabled',
                'workspaceEnabled',
                'characterEnabled',
                'pluginsEnabled',
              ] as const
            ).map((key, i) => (
              <div className="command-setting-row" key={key}>
                <label htmlFor={`memory-${key}`}>
                  {t(
                    `memory.${(['enabled', 'profile', 'workspace', 'character', 'plugins'] as const)[i]!}`,
                  )}
                </label>
                <Switch
                  id={`memory-${key}`}
                  checked={settings[key]}
                  disabled={pending}
                  onCheckedChange={(checked) => setSettings({ ...settings, [key]: checked })}
                />
              </div>
            ))}
            <p className="p-3 text-ui-sm text-muted-foreground">{t('memory.pluginsHint')}</p>
            <div className="command-setting-row">
              <span>{t('memory.model')}</span>
              <Select
                aria-label={t('memory.model')}
                placeholder={t('memory.chooseModel')}
                value={settings.modelSelection ? JSON.stringify(settings.modelSelection) : ''}
                options={models}
                disabled={pending}
                onValueChange={(value) =>
                  setSettings({
                    ...settings,
                    modelSelection: JSON.parse(value) as NonNullable<
                      typeof settings.modelSelection
                    >,
                  })
                }
              />
            </div>
            <div className="p-3">
              <Button
                disabled={pending || !overview || (settings.enabled && !settings.modelSelection)}
                onClick={() =>
                  void act(async () => {
                    await services.memory.saveSettings({
                      ...settings,
                      requestKey: crypto.randomUUID(),
                      expectedRevision: settingsRevision,
                    });
                    const current = await refresh();
                    setSettings(editableSettings(current.settings));
                    setSettingsRevision(current.settings.revision);
                  })
                }
              >
                {t('memory.save')}
              </Button>
            </div>
          </div>
        )}
        <Select
          aria-label={t('memory.scope')}
          value={selected}
          options={visibleScopes.map((s) => ({ value: scopeId(s), label: s.label }))}
          onValueChange={setSelected}
        />
        {bucket && (
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="memory-bucket">{t('memory.bucketEnabled')}</label>
            <Switch
              id="memory-bucket"
              checked={bucket.enabled}
              disabled={pending}
              onCheckedChange={(checked) => change(bucket, checked ? 'enable' : 'disable')}
            />
          </div>
        )}
        <p className="text-ui-sm text-muted-foreground">
          {t('memory.capacity', {
            used,
            limit:
              MEMORY_LIMITS.characters[
                bucket?.kind ?? scopes.find((s) => scopeId(s) === selected)?.kind ?? 'profile'
              ],
            count: bucket?.entries.length ?? 0,
          })}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={pending}
            onClick={() =>
              void act(async () => {
                const scope = visibleScopes.find((s) => scopeId(s) === selected);
                if (!scope) return;
                const b =
                  bucket ??
                  (await services.memory.ensureBucket({
                    kind: scope.kind,
                    scopeKey: scope.scopeKey,
                  }));
                setEdit({ bucket: b, text: '', classification: 'fact' });
              }, true)
            }
          >
            {t('memory.add')}
          </Button>
          {bucket && (
            <Button variant="outline" disabled={pending} onClick={() => change(bucket, 'reset')}>
              {t('memory.reset')}
            </Button>
          )}
        </div>
        {!bucket?.entries.length && <p className="text-muted-foreground">{t('memory.empty')}</p>}
        {bucket?.entries.map((entry) => (
          <article key={entry.entryId} className="rounded-md border border-border p-4 space-y-2">
            <p className="whitespace-pre-wrap break-words">{entry.text}</p>
            <p className="text-ui-sm text-muted-foreground">
              {t(`memory.${entry.classification}`)} ·{' '}
              {t(entry.locked ? 'memory.locked' : 'memory.automatic')} · {t('memory.updated')}{' '}
              {new Date(entry.updatedAt).toLocaleString()}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={pending}
                onClick={() =>
                  setEdit({ bucket, entry, text: entry.text, classification: entry.classification })
                }
              >
                {t('memory.edit')}
              </Button>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => change(bucket, entry.locked ? 'unlock' : 'lock', entry)}
              >
                {t(entry.locked ? 'memory.unlock' : 'memory.lock')}
              </Button>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => void showSources(bucket, entry)}
              >
                {t('memory.source')}
              </Button>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => change(bucket, 'delete', entry)}
              >
                {t('memory.remove')}
              </Button>
            </div>
          </article>
        ))}
        {!!overview?.injectionOmissions?.length && <p role="status">{t('memory.omitted')}</p>}
        <h2>{t('memory.tasks')}</h2>
        <p className="text-ui-sm text-muted-foreground">{t('memory.budget')}</p>
        {overview?.usage.slice(0, 7).map((day) => (
          <p key={day.day} className="text-ui-sm">
            {t('memory.usage', {
              count: day.reservedCalls,
              day: day.day,
              calls: day.reservedCalls,
              units: day.chargedUnits,
              known: day.knownTokens,
              unknown: day.unknownAttempts,
            })}
          </p>
        ))}
        {!!overview?.skipped.length && (
          <p>{t('memory.skipped', { count: overview.skipped.reduce((n, s) => n + s.count, 0) })}</p>
        )}
        {overview?.jobs
          .filter((j) => j.bucketId === bucket?.bucketId)
          .map((job) => (
            <div className="command-setting-row" key={job.jobId}>
              <span>
                {t(`memory.status.${job.state}`)} · {new Date(job.updatedAt).toLocaleString()}
                {job.errorCode === 'memory-quota-exhausted' && <p>{t('memory.quotaReached')}</p>}
                {job.errorCode === 'memory-window-unknown' && <p>{t('memory.windowUnknown')}</p>}
              </span>
              <div className="flex gap-2">
                {['failed', 'unknown'].includes(job.state) && (
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => {
                      const action = () =>
                        services.memory.retry({
                          requestKey: crypto.randomUUID(),
                          jobId: job.jobId,
                          expectedState: job.state,
                          acknowledgeUnknown: job.state === 'unknown',
                        });
                      if (job.state === 'unknown')
                        setConfirmation({
                          title: t('memory.retry'),
                          description: t('memory.unknownWarning'),
                          action,
                        });
                      else void act(action);
                    }}
                  >
                    {t('memory.retry')}
                  </Button>
                )}
                {['queued', 'blocked_connection', 'failed', 'unknown'].includes(job.state) && (
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      void act(() =>
                        services.memory.dismiss({
                          requestKey: crypto.randomUUID(),
                          jobId: job.jobId,
                          expectedState: job.state,
                        }),
                      )
                    }
                  >
                    {t('memory.dismiss')}
                  </Button>
                )}
              </div>
            </div>
          ))}
        {overview?.nextCursor != null && (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              cursorLimit.current = overview.nextCursor!;
              void act(async () => {});
            }}
          >
            {t('memory.more')}
          </Button>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => void act(() => services.exportMemory())}
          >
            {t('memory.export')}
          </Button>
          <Button
            variant="destructive"
            disabled={pending || !overview}
            onClick={() =>
              setConfirmation({
                title: t('memory.purge'),
                description: t('memory.purgeWarning'),
                action: async () => {
                  await services.memory.purge({
                    requestKey: crypto.randomUUID(),
                    expectedRevision: overview!.settings.revision,
                  });
                  const v = await refresh();
                  setSettings(editableSettings(v.settings));
                  setSettingsRevision(v.settings.revision);
                },
              })
            }
          >
            {t('memory.purge')}
          </Button>
        </div>
        <Dialog
          open={!!edit}
          onOpenChange={(open) => {
            if (!open && !pending) setEdit(undefined);
          }}
        >
          <DialogContent>
            <DialogTitle>{t(edit?.entry ? 'memory.edit' : 'memory.add')}</DialogTitle>
            <DialogDescription>{t('memory.cutoff')}</DialogDescription>
            <textarea
              aria-label={t('memory.body')}
              className="min-h-28 w-full rounded-md border border-border p-3"
              value={edit?.text ?? ''}
              maxLength={2000}
              onChange={(e) => edit && setEdit({ ...edit, text: e.target.value })}
            />
            <Select
              aria-label={t('memory.classification')}
              value={edit?.classification ?? 'fact'}
              options={(['fact', 'preference', 'inference'] as const).map((value) => ({
                value,
                label: t(`memory.${value}`),
              }))}
              onValueChange={(classification) => edit && setEdit({ ...edit, classification })}
            />
            <DialogFooter>
              <Button variant="outline" disabled={pending} onClick={() => setEdit(undefined)}>
                {t('memory.cancel')}
              </Button>
              <Button
                disabled={pending || !edit?.text.trim()}
                onClick={() =>
                  edit &&
                  void act(() =>
                    services.memory.mutate({
                      requestKey: crypto.randomUUID(),
                      bucketId: edit.bucket.bucketId,
                      expectedVersion: edit.bucket.version,
                      op: edit.entry ? 'edit' : 'add',
                      text: edit.text,
                      classification: edit.classification,
                      ...(edit.entry
                        ? { target: { entryId: edit.entry.entryId, revision: edit.entry.revision } }
                        : {}),
                    }),
                  )
                }
              >
                {t('memory.keep')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog
          open={!!confirmation}
          onOpenChange={(open) => {
            if (!open && !pending) setConfirmation(undefined);
          }}
        >
          <DialogContent>
            <DialogTitle>{confirmation?.title}</DialogTitle>
            <DialogDescription>{confirmation?.description}</DialogDescription>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => setConfirmation(undefined)}
              >
                {t('memory.cancel')}
              </Button>
              <Button
                disabled={pending}
                onClick={() => confirmation && void act(confirmation.action)}
              >
                {t('memory.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog
          open={!!sources}
          onOpenChange={(open) => {
            if (!open) setSources(undefined);
          }}
        >
          <DialogContent>
            <DialogTitle>{t('memory.source')}</DialogTitle>
            <DialogDescription>{t('memory.sourceDescription')}</DialogDescription>
            <div className="max-h-80 overflow-y-auto space-y-3">
              {sources?.nodes
                .filter((n) => n.type === 'source' || n.type === 'manual')
                .map((node) => (
                  <div key={node.key}>
                    <p>
                      {t(
                        node.type === 'manual'
                          ? 'memory.manualSource'
                          : 'memory.conversationSource',
                      )}{' '}
                      ·{' '}
                      {new Date(
                        Number(node.data['completed_at'] ?? node.data['created_at']),
                      ).toLocaleString()}
                    </p>
                    {node.type === 'source' &&
                      (typeof node.data['session_id'] === 'string' ? (
                        <Button
                          variant="link"
                          onClick={() => onOpenSession(node.data['session_id'] as string)}
                        >
                          {t('memory.openConversation')}
                        </Button>
                      ) : (
                        <p>{t('memory.originalMissing')}</p>
                      ))}
                  </div>
                ))}
            </div>
            {sources?.cursor != null && (
              <Button
                disabled={pending}
                onClick={() =>
                  void act(async () => {
                    const page = await services.memory.provenance({
                      bucketId: sources.bucketId,
                      entryId: sources.entry.entryId,
                      revision: sources.entry.revision,
                      cursor: sources.cursor!,
                    });
                    setSources({
                      ...sources,
                      nodes: [...sources.nodes, ...page.nodes],
                      cursor: page.nextCursor,
                    });
                  })
                }
              >
                {t('memory.more')}
              </Button>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </section>
  );
}
