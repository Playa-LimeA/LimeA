import { browserTools } from '../../../../shared/contracts/browser';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { getModelReasoningControls } from '../../../../shared/models/model-reasoning';
import type { ModelServiceVendor, ModelSettingsView } from '../../../../shared/contracts/chat';
import { AGENT_READ_TOOLS, type SubagentSettings } from '../../../../shared/contracts/subagents';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import '../chat/subagents.css';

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
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<'saved' | 'failedAction' | null>(null);
  useEffect(() => {
    let active = true;
    void services
      .subagentRequest({ action: 'settings' })
      .then((value) => {
        if (active) setSettings(value as SubagentSettings);
      })
      .catch(() => {
        if (active) setNotice('failedAction');
      });
    return () => {
      active = false;
    };
  }, [services]);
  const modelOptions = [
    { value: 'inherit', label: t('subagents.inherit') },
    ...models.profiles.flatMap((p) =>
      p.models.map((m) => ({
        value: JSON.stringify({ profileId: p.profileId, offeringId: m.offeringId }),
        label: `${p.name} · ${m.offeringId}`,
      })),
    ),
  ];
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
  const update = (index: number, patch: Partial<SubagentSettings['presets'][number]>) =>
    setSettings((current) =>
      current
        ? {
            ...current,
            presets: current.presets.map((p, i) => (i === index ? { ...p, ...patch } : p)),
          }
        : current,
    );
  async function save() {
    if (!settings || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      setSettings(
        (await services.subagentRequest({ action: 'save-settings', settings })) as SubagentSettings,
      );
      setNotice('saved');
    } catch {
      setNotice('failedAction');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('subagents.title')}</h1>
          <p>{t('subagents.description')}</p>
        </header>
        {settings && (
          <fieldset disabled={busy}>
            <div className="command-setting-row">
              <label htmlFor="agents-enabled">{t('subagents.enabled')}</label>
              <Switch
                id="agents-enabled"
                checked={settings.enabled}
                onCheckedChange={(enabled) => setSettings({ ...settings, enabled })}
              />
            </div>
            <div className="command-setting-row">
              <label htmlFor="agents-concurrency">{t('subagents.concurrency')}</label>
              <Select
                id="agents-concurrency"
                value={String(settings.concurrency)}
                onValueChange={(value) => setSettings({ ...settings, concurrency: Number(value) })}
                options={Array.from({ length: 8 }, (_, i) => ({
                  value: String(i + 1),
                  label: String(i + 1),
                }))}
              />
            </div>
            {settings.presets.map((preset, i) => (
              <section className="subagent-preset" key={preset.id}>
                <h2>{t(`subagents.${preset.id}`)}</h2>
                <label>
                  {t('subagents.name')}
                  <Input
                    value={preset.name}
                    maxLength={80}
                    onChange={(e) => update(i, { name: e.target.value })}
                  />
                </label>
                <label>
                  {t('subagents.model')}
                  <Select
                    value={preset.modelId ?? 'inherit'}
                    options={modelOptions}
                    onValueChange={(value) =>
                      update(i, {
                        modelId: value === 'inherit' ? null : value,
                        reasoningLevel: null,
                      })
                    }
                  />
                </label>
                <label>
                  {t('subagents.reasoning')}
                  <Select
                    value={preset.reasoningLevel ?? 'inherit'}
                    options={levels(preset.modelId)}
                    onValueChange={(value) =>
                      update(i, { reasoningLevel: value === 'inherit' ? null : value })
                    }
                  />
                </label>
                <label>
                  {t('subagents.instructions')}
                  <textarea
                    value={preset.instructions}
                    maxLength={4000}
                    onChange={(e) => update(i, { instructions: e.target.value })}
                  />
                </label>
                <div className="subagent-tools">
                  {(
                    [...AGENT_READ_TOOLS, ...browserTools, 'Write', 'Edit', 'shell', 'job'] as const
                  ).map((tool) => (
                    <label key={tool}>
                      <Switch
                        size="sm"
                        checked={preset.tools.includes(tool)}
                        onCheckedChange={(enabled) =>
                          update(i, {
                            tools: enabled
                              ? [...preset.tools, tool]
                              : preset.tools.filter((name) => name !== tool),
                          })
                        }
                      />
                      {t(`subagents.tools.${tool}`)}
                    </label>
                  ))}
                </div>
              </section>
            ))}
            <div className="mt-6">
              <Button onClick={() => void save()} disabled={busy}>
                {t('subagents.save')}
              </Button>
            </div>
          </fieldset>
        )}
        {notice && (
          <p role={notice === 'failedAction' ? 'alert' : 'status'}>{t(`subagents.${notice}`)}</p>
        )}
      </div>
    </section>
  );
}
