import { ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { TeamReadSettings } from '../../../../shared/contracts/team-read';
import { permissionModeSchema, type PermissionMode } from '../../../../shared/contracts/workspaces';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';

export function useTeamReadSettings(services: DesktopApi, characterId: string) {
  const [settings, setSettings] = useState<TeamReadSettings | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setSettings(await services.getTeamReadSettings(characterId));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [services, characterId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function change(mode: PermissionMode | null) {
    if (!settings || pending) return;
    setPending(true);
    setFailed(false);
    try {
      setSettings(
        await services.changeTeamReadSettings({ characterId, revision: settings.revision, mode }),
      );
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return { settings, pending, failed, refresh, change };
}

export function TeamReadPermission({
  read,
  disabled,
}: {
  read: ReturnType<typeof useTeamReadSettings>;
  disabled: boolean;
}) {
  const { t } = useTranslation('shell');
  const { settings, pending, failed, refresh, change } = read;
  return (
    <>
      {settings?.supported && (
        <div className="team-settings-row">
          <span>{t('chat.team.readPermission')}</span>
          <div className="chat-composer-select" data-permission-mode={settings.mode ?? undefined}>
            <Select<PermissionMode | 'default'>
              aria-label={t('chat.team.readPermission')}
              className="chat-composer-select-trigger"
              contentClassName="chat-permission-select-content"
              value={settings.mode ?? 'default'}
              disabled={disabled || pending || failed}
              icon={<ShieldCheck aria-hidden="true" className="size-icon-md" />}
              options={[
                {
                  value: 'default',
                  label:
                    settings.mode === null
                      ? t('chat.team.readInherit', {
                          mode: t(`chat.permission_${settings.effectiveMode}`),
                        })
                      : t('chat.team.defaultWorkPermission'),
                },
                ...permissionModeSchema.options.map((value) => ({
                  value,
                  label: t(`chat.permission_${value}`),
                  ...(value === 'full' ? { className: 'ui-select-item-full-access' } : {}),
                })),
              ]}
              onValueChange={(value) => void change(value === 'default' ? null : value)}
            />
          </div>
        </div>
      )}
      {failed && (
        <div role="alert" className="team-read-actions">
          <span>{t('chat.team.readSettingsFailed')}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()}>
            {t('chat.team.retry')}
          </Button>
        </div>
      )}
    </>
  );
}
