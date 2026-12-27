import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, Database } from 'lucide-react';
import { MemoryHistorySection } from './memory-history-section';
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
import { MemoryConfiguration } from './memory-configuration';
import { MemorySettingsSection } from './memory-settings-section';
import './memory-settings-page.css';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../components/ui/dialog';

type Scope = { kind: MemoryBucket['kind']; scopeKey: string; label: string };
type FeedbackArea = 'settings' | 'entries' | 'history' | 'data';
type Feedback = { area: FeedbackArea; text: string; error: boolean };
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
  const [savedSettings, setSavedSettings] = useState<ReturnType<typeof editableSettings>>();
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [loadRevision, setLoadRevision] = useState(0);
  const [models, setModels] = useState<{ value: string; label: string }[]>([]);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const cursorLimit = useRef(0);
  const [selected, setSelected] = useState(scopeId({ kind: 'profile', scopeKey: 'global' }));
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const [loadError, setLoadError] = useState('');
  const latestOverview = useRef<MemoryOverview | undefined>(undefined);
  const loadGeneration = useRef(0);
  const dirty = !!settings && JSON.stringify(settings) !== JSON.stringify(savedSettings);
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
    area?: FeedbackArea;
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
  const acceptOverview = useCallback((value: MemoryOverview) => {
    if (
      latestOverview.current &&
      value.settings.dataRevision < latestOverview.current.settings.dataRevision
    )
      return latestOverview.current;
    latestOverview.current = value;
    setOverview(value);
    return value;
  }, []);
  const refresh = useCallback(async () => {
    const generation = loadGeneration.current;
    const value = await readOverview();
    return generation === loadGeneration.current
      ? acceptOverview(value)
      : (latestOverview.current ?? value);
  }, [readOverview, acceptOverview]);
  useEffect(() => {
    if (!overview || dirty || (settings && settingsRevision === overview.settings.revision)) return;
    const current = editableSettings(overview.settings);
    setSettings(current);
    setSavedSettings(current);
    setSettingsRevision(overview.settings.revision);
  }, [overview, dirty, settings, settingsRevision]);
  useEffect(() => {
    if (!feedback || feedback.error) return;
    const timer = setTimeout(() => setFeedback(undefined), 4000);
    return () => clearTimeout(timer);
  }, [feedback]);
  useEffect(() => {
    let active = true;
    const generation = ++loadGeneration.current;
    setLoadError('');
    // The overview request waits for backend readiness; workspace reads require it to be ready.
    void services.memory
      .getOverview()
      .then(
        async (value) =>
          [
            value,
            ...(await Promise.all([
              services.getModelSettings().catch(() => {
                if (active) setLoadError(t('memory.loadFailed'));
                return { profiles: [] };
              }),
              services.getWorkspaces('work').catch(() => {
                if (active) setLoadError(t('memory.loadFailed'));
                return { recent: [] };
              }),
              services.characterLibrary({ type: 'list' }).catch(() => {
                if (active) setLoadError(t('memory.loadFailed'));
                return [];
              }),
            ])),
          ] as const,
      )
      .then(([value, model, workspaces, characters]) => {
        if (!active) return;
        acceptOverview(value);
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
        if (active) setLoadError(t('memory.loadFailed'));
      });
    const timer = setInterval(() => {
      if (active)
        void readOverview()
          .then((v) => {
            if (active) acceptOverview(v);
          })
          .catch(() => {});
    }, 5000);
    return () => {
      active = false;
      loadGeneration.current = generation + 1;
      clearInterval(timer);
    };
  }, [services, t, readOverview, loadRevision, acceptOverview]);
  const act = async (
    action: () => Promise<unknown>,
    {
      keepEditor = false,
      area = 'entries',
      notice = 'saved',
    }: {
      keepEditor?: boolean;
      area?: FeedbackArea;
      notice?: 'saved' | 'exportComplete' | false;
    } = {},
  ) => {
    if (pending) return;
    const generation = loadGeneration.current;
    setPending(true);
    setFeedback(undefined);
    try {
      const result = await action();
      await refresh();
      if (generation !== loadGeneration.current) return;
      if (notice && result !== false)
        setFeedback({ area, text: t(`memory.${notice}`), error: false });
      if (!keepEditor) setEdit(undefined);
      setConfirmation(undefined);
    } catch {
      if (generation !== loadGeneration.current) return;
      setFeedback({ area, text: t('memory.failed'), error: true });
      await refresh().catch(() => {});
    } finally {
      setPending(false);
    }
  };
  const feedbackFor = (area: FeedbackArea) =>
    feedback?.area === area ? (
      <p
        className="memory-settings-feedback"
        role={feedback.error ? 'alert' : 'status'}
        data-error={feedback.error}
      >
        {feedback.text}
      </p>
    ) : null;
  const resetDraft = (value: MemoryOverview['settings']) => {
    setSettings(editableSettings(value));
    setSavedSettings(editableSettings(value));
    setSettingsRevision(value.revision);
  };
  const saveSettings = async () => {
    if (!settings) return;
    await services.memory.saveSettings({
      ...settings,
      requestKey: crypto.randomUUID(),
      expectedRevision: settingsRevision,
    });
    resetDraft((await refresh()).settings);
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
    await act(
      async () => {
        const page = await services.memory.provenance({
          bucketId: b.bucketId,
          entryId: entry.entryId,
          revision: entry.revision,
        });
        setSources({ bucketId: b.bucketId, entry, nodes: page.nodes, cursor: page.nextCursor });
      },
      { notice: false },
    );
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
  const scopeActive =
    !!bucket &&
    !!overview?.settings.enabled &&
    overview.settings[`${bucket.kind}Enabled`] &&
    bucket.enabled;
  return (
    <section className="settings-page memory-settings-page" aria-busy={!overview || pending}>
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('memory.title')}</h1>
          <p>{t('memory.description')}</p>
        </header>
        {!overview && !loadError && (
          <p className="memory-settings-note" role="status">
            {t('memory.loading')}
          </p>
        )}
        {loadError && (
          <div className="memory-settings-load-error">
            <p role="alert" className="memory-settings-feedback" data-error="true">
              {loadError}
            </p>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setLoadRevision((v) => v + 1)}
            >
              {t('memory.reload')}
            </Button>
          </div>
        )}
        {settings && (
          <MemoryConfiguration
            draft={settings}
            models={models}
            pending={pending}
            dirty={dirty}
            conflict={dirty && !!overview && settingsRevision !== overview.settings.revision}
            canReconfirm={!dirty && !!overview?.settings.modelSelection}
            onChange={setSettings}
            onApply={() => void act(saveSettings, { area: 'settings' })}
            onDiscard={() => {
              if (overview) resetDraft(overview.settings);
              setFeedback(undefined);
            }}
            onReconfirm={() =>
              setConfirmation({
                title: t('memory.reconfirm'),
                description: t('memory.settingsCutoff'),
                area: 'settings',
                action: saveSettings,
              })
            }
          />
        )}
        {feedbackFor('settings')}
        <MemorySettingsSection
          id="memory-entries-heading"
          title={t('memory.entriesTitle')}
          icon={{ name: 'memory-saved', fallback: BookOpen }}
          description={t('memory.entriesHint')}
        >
          <div className="settings-preference-group">
            <div className="memory-settings-toolbar">
              <Select
                aria-label={t('memory.scope')}
                disabled={!overview || pending}
                value={selected}
                options={visibleScopes.map((s) => ({ value: scopeId(s), label: s.label }))}
                onValueChange={setSelected}
              />
              <Button
                disabled={pending || !overview}
                onClick={() =>
                  void act(
                    async () => {
                      const scope = visibleScopes.find((s) => scopeId(s) === selected);
                      if (!scope) return;
                      const b =
                        bucket ??
                        (await services.memory.ensureBucket({
                          kind: scope.kind,
                          scopeKey: scope.scopeKey,
                        }));
                      setEdit({ bucket: b, text: '', classification: 'fact' });
                    },
                    { keepEditor: true, notice: false },
                  )
                }
              >
                {t('memory.add')}
              </Button>
            </div>
            {bucket && (
              <div
                className="command-setting-row memory-settings-row memory-scope-state"
                data-inactive={!scopeActive}
              >
                <div>
                  <label htmlFor="memory-bucket">{t('memory.bucketEnabled')}</label>
                  <p>
                    {t(
                      !overview?.settings.enabled
                        ? 'memory.disabledStatus'
                        : !overview.settings[`${bucket.kind}Enabled`]
                          ? 'memory.categoryDisabled'
                          : !bucket.enabled
                            ? 'memory.scopeDisabled'
                            : 'memory.scopeActive',
                    )}
                  </p>
                </div>
                <Switch
                  id="memory-bucket"
                  checked={bucket.enabled}
                  disabled={pending}
                  onCheckedChange={(checked) => change(bucket, checked ? 'enable' : 'disable')}
                />
              </div>
            )}
            {overview && !bucket?.entries.length && (
              <div className="memory-settings-empty">
                <p>{t('memory.empty')}</p>
                <p className="memory-settings-note">
                  {t(
                    overview?.settings.enabled
                      ? 'memory.emptyEnabledHint'
                      : 'memory.emptyDisabledHint',
                  )}
                </p>
              </div>
            )}
            {bucket?.entries.map((entry) => (
              <article key={entry.entryId} className="memory-entry">
                <p className="whitespace-pre-wrap break-words">{entry.text}</p>
                <p className="text-ui-sm text-muted-foreground">
                  {t(`memory.${entry.classification}`)} ·{' '}
                  {t(entry.locked ? 'memory.locked' : 'memory.automatic')} · {t('memory.updated')}{' '}
                  {new Date(entry.updatedAt).toLocaleString()}
                </p>
                <div className="memory-settings-actions">
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      setEdit({
                        bucket,
                        entry,
                        text: entry.text,
                        classification: entry.classification,
                      })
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
          </div>
          {bucket && (
            <div className="memory-settings-toolbar">
              <p className="memory-settings-note">
                {t('memory.capacity', {
                  used,
                  limit: MEMORY_LIMITS.characters[bucket.kind],
                  count: bucket.entries.length,
                })}
              </p>
              <Button variant="ghost" disabled={pending} onClick={() => change(bucket, 'reset')}>
                {t('memory.reset')}
              </Button>
            </div>
          )}
          {!!overview?.injectionOmissions?.length && (
            <p className="memory-settings-note">{t('memory.omitted')}</p>
          )}
          {feedbackFor('entries')}
        </MemorySettingsSection>
        <MemoryHistorySection
          overview={overview}
          pending={pending}
          scopeLabels={
            new Map(
              overview?.buckets.map((b) => [
                b.bucketId,
                visibleScopes.find((s) => scopeId(s) === scopeId(b))?.label ??
                  t(`memory.${b.kind}`),
              ]),
            )
          }
          onRetry={(job) => {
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
                area: 'history',
                action,
              });
            else void act(action, { area: 'history' });
          }}
          onDismiss={(job) =>
            void act(
              () =>
                services.memory.dismiss({
                  requestKey: crypto.randomUUID(),
                  jobId: job.jobId,
                  expectedState: job.state,
                }),
              { area: 'history' },
            )
          }
          onMore={() => {
            cursorLimit.current = overview!.nextCursor!;
            void act(async () => {}, { area: 'history', notice: false });
          }}
        />
        {feedbackFor('history')}
        <MemorySettingsSection
          id="memory-data-heading"
          title={t('memory.dataTitle')}
          icon={{ name: 'database', fallback: Database }}
        >
          <div className="settings-preference-group">
            <div className="command-setting-row memory-settings-row memory-data-row">
              <div>
                <h3>{t('memory.export')}</h3>
                <p>{t('memory.exportHint')}</p>
              </div>
              <Button
                variant="outline"
                disabled={pending || !overview}
                onClick={() =>
                  void act(
                    async () => {
                      const result = await services.exportMemory();
                      return result.status === 'saved';
                    },
                    { area: 'data', notice: 'exportComplete' },
                  )
                }
              >
                {t('memory.export')}
              </Button>
            </div>
            <div className="command-setting-row memory-settings-row memory-data-row">
              <div>
                <h3>{t('memory.purge')}</h3>
                <p>{t('memory.purgeHint')}</p>
              </div>
              <Button
                variant="destructive"
                disabled={pending || !overview}
                onClick={() =>
                  setConfirmation({
                    title: t('memory.purge'),
                    description: t('memory.purgeWarning'),
                    area: 'data',
                    action: async () => {
                      await services.memory.purge({
                        requestKey: crypto.randomUUID(),
                        expectedRevision: overview!.settings.revision,
                      });
                      resetDraft((await refresh()).settings);
                    },
                  })
                }
              >
                {t('memory.purge')}
              </Button>
            </div>
          </div>
          {feedbackFor('data')}
        </MemorySettingsSection>
        <Dialog
          open={!!edit}
          onOpenChange={(open) => {
            if (!open && !pending) setEdit(undefined);
          }}
        >
          <DialogContent>
            <DialogTitle>{t(edit?.entry ? 'memory.edit' : 'memory.add')}</DialogTitle>
            <DialogDescription>{t('memory.cutoff')}</DialogDescription>
            {feedback?.error && feedbackFor('entries')}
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
            {feedback?.error && feedbackFor(confirmation?.area ?? 'entries')}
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
                onClick={() =>
                  confirmation &&
                  void act(confirmation.action, { area: confirmation.area ?? 'entries' })
                }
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
                  void act(
                    async () => {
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
                    },
                    { notice: false },
                  )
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
