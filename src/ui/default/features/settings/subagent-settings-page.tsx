import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { browserTools } from '../../../../shared/contracts/browser';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  ChevronRight,
  Compass,
  Copy,
  Plus,
  ScanSearch,
  Settings2,
  SquareTerminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { getModelReasoningControls } from '../../../../shared/models/model-reasoning';
import type { ModelServiceVendor, ModelSettingsView } from '../../../../shared/contracts/chat';
import {
  AGENT_READ_TOOLS,
  isBuiltinAgentPreset,
  MAX_CUSTOM_AGENT_PRESETS,
  type AgentPreset,
  type AgentSettingsChange,
  type SubagentSettings,
} from '../../../../shared/contracts/subagents';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { Textarea } from '../../components/ui/textarea';
import './subagent-settings-page.css';

const presetIcons = { explore: Compass, review: ScanSearch, execute: SquareTerminal };
const toolGroups: { id: 'files' | 'web' | 'browser' | 'commands'; tools: AgentPreset['tools'] }[] =
  [
    { id: 'files', tools: ['Read', 'ReadImage', 'Glob', 'Grep', 'Write', 'Edit'] },
    { id: 'web', tools: ['WebFetch', 'WebSearch'] },
    { id: 'browser', tools: [...browserTools] },
    { id: 'commands', tools: ['Skill', 'shell', 'job'] },
  ];

export function SubagentSettingsPage({
  services,
  models,
  vendors,
}: {
  services: DesktopApi;
  models: ModelSettingsView;
  vendors: ModelServiceVendor[];
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<SubagentSettings | null>(null);
  const [draft, setDraft] = useState<AgentPreset | null>(null);
  const initialDraft = useRef<AgentPreset | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AgentPreset | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [notice, setNotice] = useState<'saved' | 'settingsFailed' | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadRevision, setLoadRevision] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<AgentPreset['id'] | null>(null);
  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    void services
      .subagentRequest({ action: 'settings' })
      .then((value) => {
        if (active) setSettings(value as SubagentSettings);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [services, loadRevision]);
  const editingId = draft?.id;
  useEffect(() => {
    if (editingId) {
      contentRef.current?.querySelector<HTMLInputElement>('#agent-name')?.focus();
    } else if (returnTo.current) {
      const target =
        contentRef.current?.querySelector<HTMLButtonElement>(
          `[data-preset="${returnTo.current}"]`,
        ) ?? contentRef.current?.querySelector<HTMLButtonElement>('[data-new-agent]');
      target?.focus();
      returnTo.current = null;
    }
  }, [editingId]);
  const modelOptions = [
    { value: 'inherit', label: t('subagents.inherit') },
    ...models.profiles.flatMap((p) =>
      p.models.map((m) => ({
        value: JSON.stringify({ profileId: p.profileId, offeringId: m.offeringId }),
        label: `${p.name} · ${m.offeringId}`,
      })),
    ),
  ];
  if (draft?.modelId && !modelOptions.some((option) => option.value === draft.modelId)) {
    modelOptions.push({ value: draft.modelId, label: t('subagents.modelUnavailable') });
  }
  const levels = (modelId: string | null) => {
    const selected = modelId
      ? JSON.parse(modelId)
      : { profileId: models.activeProfileId, offeringId: models.offeringId };
    const profile = models.profiles.find((p) => p.profileId === selected.profileId);
    const model = profile?.models.find((m) => m.offeringId === selected.offeringId);
    const option = vendors
      .flatMap((v) => v.channels)
      .find((c) => c.providerId === profile?.providerId)
      ?.models.find((m) => m.offeringId === selected.offeringId);
    const controls = getModelReasoningControls(
      option,
      profile?.protocol ?? 'chat-completions',
      model?.metadata?.reasoning,
      profile?.baseURL,
    );
    return [
      { value: 'inherit', label: t(modelId ? 'subagents.modelDefault' : 'subagents.inherit') },
      ...controls.levels.map((value) => ({ value, label: value })),
    ];
  };
  const updateDraft = (patch: Partial<AgentPreset>) =>
    setDraft((current) => (current ? { ...current, ...patch } : current));
  const isNew = draft?.id === 'new';
  const customPresets =
    settings?.presets.filter((preset) => !isBuiltinAgentPreset(preset.id)) ?? [];
  const canCreate = customPresets.length < MAX_CUSTOM_AGENT_PRESETS;
  const original =
    settings?.presets.find((preset) => preset.id === editingId) ?? initialDraft.current;
  const duplicateName = Boolean(
    draft &&
    settings?.presets.some(
      (preset) =>
        preset.id !== draft.id &&
        preset.name.toLocaleLowerCase() === draft.name.trim().toLocaleLowerCase(),
    ),
  );
  const dirty = Boolean(
    draft &&
    ((isNew && draft.name.trim()) ||
      (original && JSON.stringify(draft) !== JSON.stringify(original))),
  );
  const openEditor = (preset?: AgentPreset, copy = false) => {
    setNotice(null);
    let name = '';
    if (preset && copy) {
      let suffix = 1;
      do {
        const ending = t('subagents.copySuffix', { count: suffix++ });
        name = preset.name.slice(0, 80 - ending.length) + ending;
      } while (
        settings?.presets.some((p) => p.name.toLocaleLowerCase() === name.toLocaleLowerCase())
      );
    }
    const next: AgentPreset = preset
      ? { ...preset, tools: [...preset.tools], ...(copy ? { id: 'new', name } : {}) }
      : {
          id: 'new',
          name: '',
          description: '',
          instructions: '',
          modelId: null,
          reasoningLevel: null,
          tools: [...AGENT_READ_TOOLS],
        };
    initialDraft.current = structuredClone(next);
    setDraft(next);
  };
  const closeEditor = (focusId = draft?.id ?? null) => {
    returnTo.current = focusId;
    setDraft(null);
    setConfirmDiscard(false);
  };
  const goBack = () => {
    if (busy) return;
    if (dirty) setConfirmDiscard(true);
    else closeEditor();
  };
  async function save(change: AgentSettingsChange, finishEditing = false) {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const saved = (await services.subagentRequest(change)) as SubagentSettings;
      setSettings(saved);
      if (finishEditing)
        closeEditor(
          change.action === 'create-preset'
            ? (saved.presets.find((preset) => preset.name === change.preset.name.trim())?.id ??
                'new')
            : (draft?.id ?? null),
        );
      setNotice('saved');
      return true;
    } catch {
      setNotice('settingsFailed');
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <section
      className="settings-page subagent-settings-page"
      aria-labelledby="subagent-settings-title"
    >
      <div className="settings-page-content" ref={contentRef}>
        {draft && (
          <Button
            className="subagent-settings-back"
            variant="ghost"
            size="sm"
            onClick={goBack}
            disabled={busy}
          >
            <ArrowLeft aria-hidden="true" />
            {t('subagents.backToPresets')}
          </Button>
        )}
        <header className="settings-page-header">
          <div className="subagent-settings-title-row">
            <h1 id="subagent-settings-title">
              {t(
                isNew ? 'subagents.newPreset' : draft ? 'subagents.editPreset' : 'subagents.title',
              )}
            </h1>
            {!draft && (
              <Button
                data-new-agent
                disabled={busy || !settings || !canCreate}
                size="sm"
                onClick={() => openEditor()}
                title={
                  !canCreate
                    ? t('subagents.presetLimit', { count: MAX_CUSTOM_AGENT_PRESETS })
                    : undefined
                }
              >
                <Plus aria-hidden="true" />
                {t('subagents.newPreset')}
              </Button>
            )}
          </div>
          <p>{t(draft ? 'subagents.editDescription' : 'subagents.description')}</p>
        </header>
        {notice && !pendingDelete && (
          <p
            className="subagent-settings-feedback"
            data-error={notice === 'settingsFailed'}
            role={notice === 'settingsFailed' ? 'alert' : 'status'}
          >
            {t(`subagents.${notice}`)}
          </p>
        )}
        {!settings ? (
          <div className="subagent-settings-loading">
            <p role={loadFailed ? 'alert' : 'status'}>
              {t(loadFailed ? 'subagents.settingsLoadFailed' : 'subagents.loading')}
            </p>
            {loadFailed && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLoadRevision((value) => value + 1)}
              >
                {t('subagents.retry')}
              </Button>
            )}
          </div>
        ) : draft ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft.name.trim() || !draft.description.trim() || duplicateName || !dirty)
                return;
              const { id, ...preset } = draft;
              void save(
                isNew
                  ? { action: 'create-preset', preset }
                  : { action: 'update-preset', presetId: id, preset },
                true,
              );
            }}
          >
            <fieldset className="subagent-settings-fields" disabled={busy}>
              <legend className="sr-only">{t('subagents.editPreset')}</legend>
              <section className="subagent-settings-section" aria-labelledby="agent-basic-title">
                <h2 className="settings-preference-heading" id="agent-basic-title">
                  <ScrapbookIcon name="preferences" fallback={Settings2} />
                  {t('subagents.basicSettings')}
                </h2>
                <div className="settings-preference-group subagent-settings-form-group">
                  <div className="subagent-settings-field">
                    <label htmlFor="agent-name">{t('subagents.name')}</label>
                    <Input
                      id="agent-name"
                      value={draft.name}
                      maxLength={80}
                      required
                      aria-invalid={duplicateName}
                      aria-describedby={duplicateName ? 'agent-name-error' : undefined}
                      onChange={(event) => updateDraft({ name: event.target.value })}
                    />
                    {duplicateName && (
                      <p
                        id="agent-name-error"
                        className="subagent-settings-feedback"
                        data-error="true"
                        role="alert"
                      >
                        {t('subagents.duplicateName')}
                      </p>
                    )}
                  </div>
                  <div className="subagent-settings-field">
                    <label htmlFor="agent-description">{t('subagents.shortDescription')}</label>
                    <Input
                      id="agent-description"
                      value={draft.description}
                      maxLength={240}
                      required
                      placeholder={t('subagents.descriptionPlaceholder')}
                      aria-describedby="agent-description-hint"
                      onChange={(event) => updateDraft({ description: event.target.value })}
                    />
                    <p id="agent-description-hint" className="subagent-settings-field-hint">
                      {t('subagents.descriptionHint')}
                    </p>
                  </div>
                  <div className="subagent-settings-models">
                    <div className="subagent-settings-field">
                      <label htmlFor="agent-model">{t('subagents.model')}</label>
                      <Select
                        id="agent-model"
                        disabled={busy}
                        value={draft.modelId ?? 'inherit'}
                        options={modelOptions}
                        onValueChange={(value) =>
                          updateDraft({
                            modelId: value === 'inherit' ? null : value,
                            reasoningLevel: null,
                          })
                        }
                      />
                    </div>
                    <div className="subagent-settings-field">
                      <label htmlFor="agent-reasoning">{t('subagents.reasoning')}</label>
                      <Select
                        id="agent-reasoning"
                        disabled={busy}
                        value={draft.reasoningLevel ?? 'inherit'}
                        options={levels(draft.modelId)}
                        onValueChange={(value) =>
                          updateDraft({ reasoningLevel: value === 'inherit' ? null : value })
                        }
                      />
                    </div>
                  </div>
                  <div className="subagent-settings-field">
                    <label htmlFor="agent-instructions">{t('subagents.instructions')}</label>
                    <Textarea
                      id="agent-instructions"
                      value={draft.instructions}
                      rows={3}
                      maxLength={4000}
                      onChange={(event) => updateDraft({ instructions: event.target.value })}
                    />
                  </div>
                </div>
              </section>
              <section className="subagent-settings-section" aria-labelledby="agent-tools-title">
                <div className="subagent-settings-section-heading">
                  <h2 className="settings-preference-heading" id="agent-tools-title">
                    <ScrapbookIcon name="tools" fallback={Wrench} />
                    {t('subagents.availableTools')}
                    <span className="subagent-settings-count">
                      {t('subagents.toolCount', { count: draft.tools.length })}
                    </span>
                  </h2>
                  <p>{t('subagents.toolsDescription')}</p>
                </div>
                <div className="settings-preference-group subagent-settings-tool-groups">
                  {toolGroups.map((group) => {
                    const selected = group.tools.filter((tool) =>
                      draft.tools.includes(tool),
                    ).length;
                    return (
                      <details key={group.id} className="subagent-settings-tool-group">
                        <summary>
                          <ChevronRight aria-hidden="true" className="size-icon-sm" />
                          <span>{t(`subagents.toolGroups.${group.id}`)}</span>
                          <span className="subagent-settings-count">
                            {selected} / {group.tools.length}
                          </span>
                        </summary>
                        <fieldset disabled={busy} className="subagent-settings-tool-options">
                          <legend className="sr-only">
                            {t(`subagents.toolGroups.${group.id}`)}
                          </legend>
                          <div className="subagent-settings-tool-actions">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() =>
                                updateDraft({
                                  tools:
                                    selected === group.tools.length
                                      ? draft.tools.filter((tool) => !group.tools.includes(tool))
                                      : [...new Set([...draft.tools, ...group.tools])],
                                })
                              }
                            >
                              {t(
                                selected === group.tools.length
                                  ? 'subagents.clearGroup'
                                  : 'subagents.selectGroup',
                              )}
                            </Button>
                          </div>
                          <div className="subagent-settings-tool-grid">
                            {group.tools.map((tool) => (
                              <label key={tool} htmlFor={`agent-tool-${tool}`}>
                                <span>{t(`subagents.tools.${tool}`)}</span>
                                <Switch
                                  id={`agent-tool-${tool}`}
                                  size="sm"
                                  checked={draft.tools.includes(tool)}
                                  disabled={busy}
                                  onCheckedChange={(enabled) =>
                                    updateDraft({
                                      tools: enabled
                                        ? [...new Set([...draft.tools, tool])]
                                        : draft.tools.filter((name) => name !== tool),
                                    })
                                  }
                                />
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      </details>
                    );
                  })}
                </div>
              </section>
              <div className="subagent-settings-editor-actions">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setNotice(null);
                    closeEditor();
                  }}
                >
                  {t('subagents.cancel')}
                </Button>
                <Button
                  type="submit"
                  disabled={
                    busy ||
                    !draft.name.trim() ||
                    !draft.description.trim() ||
                    duplicateName ||
                    !dirty
                  }
                >
                  {t(busy ? 'subagents.saving' : 'subagents.save')}
                </Button>
              </div>
            </fieldset>
          </form>
        ) : (
          <>
            <section className="subagent-settings-section" aria-labelledby="agents-runtime-title">
              <h2 className="settings-preference-heading" id="agents-runtime-title">
                <ScrapbookIcon name="preferences" fallback={Settings2} />
                {t('subagents.runtimeSettings')}
              </h2>
              <div className="settings-preference-group settings-preferences-group">
                <div className="command-setting-row">
                  <div>
                    <label htmlFor="agents-enabled">{t('subagents.enabled')}</label>
                    <p>{t('subagents.enabledDescription')}</p>
                  </div>
                  <Switch
                    id="agents-enabled"
                    disabled={busy}
                    checked={settings.enabled}
                    onCheckedChange={(enabled) =>
                      void save({ action: 'configure', settings: { enabled } })
                    }
                  />
                </div>
                <div className="command-setting-row">
                  <div>
                    <label htmlFor="agents-concurrency">{t('subagents.concurrency')}</label>
                    <p>{t('subagents.concurrencyDescription')}</p>
                  </div>
                  <div className="command-setting-control">
                    <Select
                      id="agents-concurrency"
                      disabled={busy}
                      value={String(settings.concurrency)}
                      onValueChange={(value) =>
                        void save({ action: 'configure', settings: { concurrency: Number(value) } })
                      }
                      options={Array.from({ length: 8 }, (_, i) => ({
                        value: String(i + 1),
                        label: String(i + 1),
                      }))}
                    />
                  </div>
                </div>
              </div>
            </section>
            <section className="subagent-settings-section" aria-labelledby="agents-custom-title">
              <h2 className="settings-preference-heading" id="agents-custom-title">
                <ScrapbookIcon name="subagent" fallback={Bot} aria-hidden="true" />
                {t('subagents.myPresets')}
                <span className="subagent-settings-count">{customPresets.length}</span>
              </h2>
              {customPresets.length ? (
                <PresetList
                  presets={customPresets}
                  modelOptions={modelOptions}
                  busy={busy}
                  canCreate={canCreate}
                  onEdit={openEditor}
                  onCopy={(preset) => openEditor(preset, true)}
                  onDelete={(preset) => {
                    setNotice(null);
                    setPendingDelete(preset);
                  }}
                />
              ) : (
                <div className="subagent-settings-empty">
                  <p>{t('subagents.customEmpty')}</p>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => openEditor()}>
                    <Plus aria-hidden="true" />
                    {t('subagents.createFirst')}
                  </Button>
                </div>
              )}
              {!canCreate && (
                <p className="subagent-settings-field-hint">
                  {t('subagents.presetLimit', { count: MAX_CUSTOM_AGENT_PRESETS })}
                </p>
              )}
            </section>
            <section className="subagent-settings-section" aria-labelledby="agents-presets-title">
              <h2 className="settings-preference-heading" id="agents-presets-title">
                <ScrapbookIcon name="subagent" fallback={Bot} aria-hidden="true" />
                {t('subagents.builtinPresets')}
                <span className="subagent-settings-count">3</span>
              </h2>
              <PresetList
                presets={settings.presets.filter((preset) => isBuiltinAgentPreset(preset.id))}
                modelOptions={modelOptions}
                busy={busy}
                canCreate={canCreate}
                onEdit={openEditor}
                onCopy={(preset) => openEditor(preset, true)}
              />
            </section>
          </>
        )}
      </div>
      <Dialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('subagents.discardTitle')}</DialogTitle>
            <DialogDescription>{t('subagents.discardDescription')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDiscard(false)}>
              {t('subagents.keepEditing')}
            </Button>
            <Button
              onClick={() => {
                setNotice(null);
                closeEditor();
              }}
            >
              {t('subagents.discard')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setPendingDelete(null);
            setNotice(null);
          }
        }}
      >
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>
              {t('subagents.deleteTitle', { name: pendingDelete?.name ?? '' })}
            </DialogTitle>
            <DialogDescription>{t('subagents.deleteDescription')}</DialogDescription>
          </DialogHeader>
          {notice === 'settingsFailed' && (
            <p className="subagent-settings-feedback" data-error="true" role="alert">
              {t('subagents.settingsFailed')}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setPendingDelete(null);
                setNotice(null);
              }}
            >
              {t('subagents.cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                if (pendingDelete)
                  void save({ action: 'delete-preset', presetId: pendingDelete.id }).then(
                    (saved) => {
                      if (saved) {
                        setPendingDelete(null);
                        contentRef.current
                          ?.querySelector<HTMLButtonElement>('[data-new-agent]')
                          ?.focus();
                      }
                    },
                  );
              }}
            >
              {t('subagents.deletePreset')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function PresetList({
  presets,
  modelOptions,
  busy,
  canCreate,
  onEdit,
  onCopy,
  onDelete,
}: {
  presets: AgentPreset[];
  modelOptions: { value: string; label: string }[];
  busy: boolean;
  canCreate: boolean;
  onEdit: (preset: AgentPreset) => void;
  onCopy: (preset: AgentPreset) => void;
  onDelete?: (preset: AgentPreset) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <div className="settings-preference-group subagent-settings-list" role="list">
      {presets.map((preset) => {
        const Icon = isBuiltinAgentPreset(preset.id) ? presetIcons[preset.id] : Bot;
        const modelLabel =
          modelOptions.find((option) => option.value === (preset.modelId ?? 'inherit'))?.label ??
          t('subagents.modelUnavailable');
        return (
          <div key={preset.id} className="subagent-settings-list-row" role="listitem">
            <Button
              variant="ghost"
              className="subagent-settings-preset"
              data-preset={preset.id}
              disabled={busy}
              aria-label={t('subagents.editNamedPreset', { name: preset.name })}
              onClick={() => onEdit(preset)}
            >
              <span className="subagent-settings-preset-icon">
                <Icon aria-hidden="true" className="size-icon-level-3" />
              </span>
              <span className="subagent-settings-preset-copy">
                <span className="subagent-settings-preset-name">
                  <strong>{preset.name}</strong>
                  <span className="subagent-settings-tool-count">
                    {t('subagents.toolCount', { count: preset.tools.length })}
                  </span>
                </span>
                <span className="subagent-settings-preset-description">
                  {preset.description || t('subagents.noDescription')}
                </span>
              </span>
              <span className="subagent-settings-preset-model" title={modelLabel}>
                {modelLabel}
              </span>
              <ChevronRight aria-hidden="true" className="subagent-settings-chevron size-icon-sm" />
            </Button>
            <div className="subagent-settings-row-actions">
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy || !canCreate}
                aria-label={t('subagents.copyNamedPreset', { name: preset.name })}
                title={t('subagents.copyPreset')}
                onClick={() => onCopy(preset)}
              >
                <ScrapbookIcon name="copy-message" fallback={Copy} aria-hidden="true" />
              </Button>
              {onDelete && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  aria-label={t('subagents.deleteNamedPreset', { name: preset.name })}
                  title={t('subagents.deletePreset')}
                  onClick={() => onDelete(preset)}
                >
                  <ScrapbookIcon name="delete-file" fallback={Trash2} />
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
