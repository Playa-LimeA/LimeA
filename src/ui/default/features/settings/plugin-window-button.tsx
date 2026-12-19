import { useState } from 'react';
import { AppWindow, ChevronDown, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  PluginManagementApi,
  PluginView,
} from '../../../../shared/contracts/plugin-management';
import { windowAccess } from '../../../../plugins/renderer/open-window';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';

export function PluginWindowButton({
  plugin,
  pending,
  services,
  compact = false,
}: {
  plugin: PluginView;
  pending: boolean;
  services: PluginManagementApi;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const declaration = plugin.windows;
  if (!declaration?.items.length) return null;
  const { windows } = windowAccess(
    services,
    plugin.id,
    declaration,
    i18n.resolvedLanguage ?? i18n.language,
    () => plugin.status === 'active',
  );
  const multiple = declaration.items.length > 1;
  const label = t('pluginManager.openWindow');
  const launch = async (id: string) => {
    if (!windows || busy) return;
    setError('');
    setOpen(false);
    setBusy(true);
    try {
      await windows.open(id);
    } catch (e) {
      const code = e instanceof Error && 'code' in e ? e.code : undefined;
      if (code !== 'canceled')
        setError(
          t(code === 'limit-reached' ? 'pluginManager.windowLimit' : 'pluginManager.windowFailed'),
        );
    } finally {
      setBusy(false);
    }
  };
  const button = (
    <Button
      variant="outline"
      size={compact ? 'icon-sm' : 'sm'}
      aria-label={label}
      title={
        windows
          ? label + ' · ' + declaration.items.map((w) => w.title).join(' / ')
          : t(`pluginManager.status.${plugin.status}`)
      }
      disabled={pending || !windows || busy}
      aria-busy={busy}
      onClick={multiple ? undefined : () => void launch(declaration.items[0]!.id)}
    >
      {busy ? (
        <LoaderCircle className="animate-spin" aria-hidden="true" />
      ) : (
        <AppWindow aria-hidden="true" />
      )}
      {!compact && label}
      {!compact && multiple && <ChevronDown aria-hidden="true" />}
    </Button>
  );
  return (
    <>
      {multiple ? (
        <Popover open={open && !!windows} onOpenChange={setOpen}>
          <PopoverTrigger asChild>{button}</PopoverTrigger>
          <PopoverContent className="plugin-manager-menu" align="end">
            {declaration.items.map((w) => (
              <Button variant="ghost" key={w.id} onClick={() => void launch(w.id)}>
                <span className="truncate" title={w.title}>
                  {w.title}
                </span>
              </Button>
            ))}
          </PopoverContent>
        </Popover>
      ) : (
        button
      )}
      {windows && error && (
        <span role="alert" className="text-xs text-destructive max-w-44">
          {error}
        </span>
      )}
    </>
  );
}
