import { useEffect, useState } from 'react';
import { FolderOpen, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SkillSettingsView, SkillView, SkillsApi } from '../../../../shared/contracts/skills';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Switch } from '../../components/ui/switch';

export function SkillsSettingsPage({ services }: { services: SkillsApi }) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<SkillSettingsView | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState<SkillView | null>(null);

  useEffect(() => {
    let current = true;
    void services
      .getSkills()
      .then((value) => {
        if (current) setSettings(value);
      })
      .catch(() => {
        if (current) {
          setFailed(true);
          setMessage(t('skills.loadFailed'));
        }
      });
    return () => {
      current = false;
    };
  }, [services, t]);

  async function update(action: () => Promise<SkillSettingsView | null>, key: string) {
    setPending(key);
    setMessage('');
    setFailed(false);
    try {
      const result = await action();
      if (result) {
        setSettings(result);
        setMessage(t('skills.saved'));
      }
    } catch {
      setFailed(true);
      setMessage(t('skills.saveFailed'));
    } finally {
      setPending(null);
    }
  }

  async function importSkill() {
    setPending('import');
    setMessage('');
    setFailed(false);
    try {
      const result = await services.importSkill();
      if (result) {
        setSettings(result);
        setMessage(t('skills.saved'));
      }
    } catch {
      setFailed(true);
      setMessage(t('skills.importFailed'));
    } finally {
      setPending(null);
    }
  }

  async function removeSkill(skill: SkillView) {
    setPending(`remove:${skill.name}`);
    setMessage('');
    setFailed(false);
    try {
      const result = await services.removeSkill({ name: skill.name });
      setSettings(result);
      setMessage(t('skills.saved'));
      setRemoving(null);
    } catch {
      setFailed(true);
      setMessage(t('skills.removeFailed'));
      setRemoving(null);
    } finally {
      setPending(null);
    }
  }

  async function openFolder() {
    setPending('open');
    setMessage('');
    setFailed(false);
    try {
      await services.openSkillsFolder();
    } catch {
      setFailed(true);
      setMessage(t('skills.openFailed'));
    } finally {
      setPending(null);
    }
  }

  const busy = pending !== null;
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.skills')}</h1>
        </header>
        <div className="settings-service-heading">
          <h2 className="settings-preference-heading">{t('skills.installed')}</h2>
          <p className="command-setting-note">{t('skills.description')}</p>
        </div>
        <div className="command-setting-control" style={{ marginBottom: 'var(--ui-gap-grid)' }}>
          <Button disabled={busy} onClick={() => void importSkill()} size="sm" variant="outline">
            <Upload aria-hidden="true" className="size-icon-sm" />
            {t('skills.import')}
          </Button>
          <Button
            disabled={busy}
            onClick={() => void update(() => services.rescanSkills(), 'rescan')}
            size="sm"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" className="size-icon-sm" />
            {t('skills.rescan')}
          </Button>
          <Button disabled={busy} onClick={() => void openFolder()} size="sm" variant="ghost">
            <FolderOpen aria-hidden="true" className="size-icon-sm" />
            {t('skills.openFolder')}
          </Button>
        </div>
        <p
          aria-live={failed ? 'assertive' : 'polite'}
          className={
            message
              ? failed
                ? 'command-setting-note text-destructive'
                : 'command-setting-note'
              : 'sr-only'
          }
          role="status"
        >
          {message}
        </p>
        {!settings ? (
          <p className="command-setting-note">{t('skills.loading')}</p>
        ) : settings.skills.length === 0 ? (
          <div className="settings-preference-group">
            <div className="command-setting-row">
              <div>
                <h3>{t('skills.empty')}</h3>
                <p>{t('skills.emptyHint')}</p>
              </div>
            </div>
          </div>
        ) : (
          <div className="settings-preference-group">
            {settings.skills.map((skill) => (
              <div className="command-setting-row" key={skill.name}>
                <div>
                  <h3>
                    {skill.name}
                    <span
                      className="command-setting-note"
                      title={
                        skill.source === 'official' ? t('skills.sourceOfficialHint') : undefined
                      }
                    >
                      {skill.source === 'official'
                        ? t('skills.sourceOfficial')
                        : t('skills.sourceUser')}
                    </span>
                    {skill.version ? (
                      <span className="command-setting-note">v{skill.version}</span>
                    ) : null}
                    {!skill.modelInvocable ? (
                      <span className="command-setting-note">{t('skills.modelHidden')}</span>
                    ) : null}
                  </h3>
                  <p>{skill.description}</p>
                  <p className="command-setting-note">
                    {t('skills.referenceCount', { count: skill.referenceCount })} ·{' '}
                    {t('skills.scriptCount', { count: skill.scriptCount })} ·{' '}
                    {t('skills.assetCount', { count: skill.assetCount })}
                  </p>
                </div>
                <div className="command-setting-control">
                  <Switch
                    aria-label={t(skill.enabled ? 'skills.disable' : 'skills.enable', {
                      name: skill.name,
                    })}
                    checked={skill.enabled}
                    disabled={busy}
                    onCheckedChange={(enabled) =>
                      void update(
                        () => services.setSkillEnabled({ name: skill.name, enabled }),
                        `toggle:${skill.name}`,
                      )
                    }
                  />
                  {skill.source === 'user' ? (
                    <Button
                      aria-label={t('skills.remove', { name: skill.name })}
                      disabled={busy}
                      onClick={() => setRemoving(skill)}
                      size="sm"
                      title={t('skills.remove', { name: skill.name })}
                      variant="ghost"
                    >
                      <Trash2 aria-hidden="true" className="size-icon-sm" />
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
        {settings && settings.warnings.length > 0 ? (
          <div className="settings-preference-group" style={{ marginTop: 'var(--ui-gap-section)' }}>
            <div className="command-setting-row">
              <div>
                <h3>{t('skills.warnings')}</h3>
                {settings.warnings.map((warning, index) => (
                  <p className="command-setting-note" key={`${warning.code}:${index}`}>
                    {warning.message}
                  </p>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>
      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('skills.removeTitle')}</DialogTitle>
            <DialogDescription>
              {t('skills.removeConfirm', { name: removing?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t('skills.cancel')}
              </Button>
            </DialogClose>
            <Button
              disabled={busy}
              onClick={() => {
                if (removing) void removeSkill(removing);
              }}
              type="button"
              variant="destructive"
            >
              {t('skills.remove', { name: removing?.name ?? '' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
