import { Brain, Layers3 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MemorySettingsInput } from '../../../../shared/contracts/memory';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { MemorySettingsSection } from './memory-settings-section';

export type MemorySettingsDraft = Omit<MemorySettingsInput, 'requestKey' | 'expectedRevision'>;

export function MemoryConfiguration({
  draft,
  models,
  pending,
  dirty,
  conflict,
  canReconfirm,
  onChange,
  onApply,
  onDiscard,
  onReconfirm,
}: {
  draft: MemorySettingsDraft;
  models: { value: string; label: string }[];
  pending: boolean;
  dirty: boolean;
  conflict: boolean;
  canReconfirm: boolean;
  onChange: (value: MemorySettingsDraft) => void;
  onApply: () => void;
  onDiscard: () => void;
  onReconfirm: () => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <>
      <MemorySettingsSection
        id="memory-settings-heading"
        title={t('memory.settingsTitle')}
        icon={{ name: 'memory', fallback: Brain }}
      >
        <div className="settings-preference-group">
          <div className="command-setting-row memory-settings-row">
            <div>
              <label htmlFor="memory-enabled">{t('memory.enabled')}</label>
              <p id="memory-enabled-hint">{t('memory.enabledHint')}</p>
            </div>
            <Switch
              id="memory-enabled"
              aria-describedby="memory-enabled-hint"
              checked={draft.enabled}
              disabled={pending}
              onCheckedChange={(enabled) => onChange({ ...draft, enabled })}
            />
          </div>
          <div className="command-setting-row memory-settings-row memory-model-row">
            <div>
              <label htmlFor="memory-model">{t('memory.model')}</label>
              <p id="memory-model-hint">{t('memory.modelHint')}</p>
            </div>
            <div className="memory-model-controls">
              <Select
                id="memory-model"
                aria-label={t('memory.model')}
                aria-describedby="memory-model-hint"
                placeholder={t('memory.chooseModel')}
                value={draft.modelSelection ? JSON.stringify(draft.modelSelection) : ''}
                options={models}
                disabled={pending}
                onValueChange={(value) =>
                  onChange({
                    ...draft,
                    modelSelection: JSON.parse(value) as NonNullable<
                      MemorySettingsDraft['modelSelection']
                    >,
                  })
                }
              />
              {canReconfirm && (
                <Button variant="link" disabled={pending} onClick={onReconfirm}>
                  {t('memory.reconfirm')}
                </Button>
              )}
            </div>
          </div>
        </div>
        <details className="memory-settings-details memory-policy-details">
          <summary>{t('memory.learningDetails')}</summary>
          <p className="memory-settings-note">{t('memory.consent')}</p>
        </details>
      </MemorySettingsSection>
      <MemorySettingsSection
        id="memory-ranges-heading"
        title={t('memory.rangesTitle')}
        icon={{ name: 'memory-scope', fallback: Layers3 }}
        description={draft.enabled ? t('memory.rangesHint') : t('memory.inactiveDraft')}
      >
        <div
          className="settings-preference-group memory-range-settings"
          data-inactive={!draft.enabled}
        >
          {(
            [
              ['profileEnabled', 'profile', 'profileHint'],
              ['workspaceEnabled', 'allWorkspaces', 'workspaceHint'],
              ['characterEnabled', 'allCharacters', 'characterHint'],
              ['pluginsEnabled', 'plugins', 'pluginsHint'],
            ] as const
          ).map(([key, label, hint]) => (
            <div className="command-setting-row memory-settings-row" key={key}>
              <div>
                <label htmlFor={`memory-${key}`}>{t(`memory.${label}`)}</label>
                <p id={`memory-${key}-hint`}>{t(`memory.${hint}`)}</p>
              </div>
              <Switch
                id={`memory-${key}`}
                aria-describedby={`memory-${key}-hint`}
                checked={draft[key]}
                disabled={pending}
                onCheckedChange={(value) => onChange({ ...draft, [key]: value })}
              />
            </div>
          ))}
        </div>
        {dirty && (
          <div className="memory-settings-savebar">
            <div>
              <p className="memory-settings-note">{t('memory.unsaved')}</p>
              <p className="memory-settings-note">{t('memory.settingsCutoff')}</p>
              {draft.enabled && !draft.modelSelection && (
                <p className="memory-settings-note">{t('memory.modelRequired')}</p>
              )}
              {conflict && (
                <p role="alert" className="memory-settings-feedback" data-error="true">
                  {t('memory.settingsConflict')}
                </p>
              )}
            </div>
            <div className="memory-settings-actions">
              <Button variant="outline" disabled={pending} onClick={onDiscard}>
                {t('memory.discard')}
              </Button>
              <Button
                disabled={pending || conflict || (draft.enabled && !draft.modelSelection)}
                onClick={onApply}
              >
                {t('memory.apply')}
              </Button>
            </div>
          </div>
        )}
      </MemorySettingsSection>
    </>
  );
}
