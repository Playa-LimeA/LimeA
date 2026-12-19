import { useTranslation } from 'react-i18next';
import { tabbable } from 'tabbable';
import type {
  PluginManagementApi,
  PluginSettingsView,
} from '../../shared/contracts/plugin-management';
import { PluginSurface } from './plugin-surface';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '../../ui/default/components/ui/dialog';

export function PluginSettingsDialog({
  plugin,
  services,
  onClose,
  onRestoreFocus,
}: {
  plugin: PluginSettingsView['plugins'][number];
  services: PluginManagementApi;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="plugin-settings-dialog"
        onKeyDown={(event) => {
          if (
            event.key !== 'Tab' ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.defaultPrevented
          )
            return;
          // Radix's default traversal does not enter a plugin's shadow root.
          // Reuse tabbable for ordering, radio groups, visibility and shadow traversal.
          const candidates = tabbable(event.currentTarget, { getShadowRoot: true });
          const active = event.nativeEvent
            .composedPath()
            .find((node) => candidates.includes(node as HTMLElement));
          const index = candidates.indexOf(active as HTMLElement);
          const next =
            index < 0
              ? event.shiftKey
                ? candidates.length - 1
                : 0
              : (index + (event.shiftKey ? -1 : 1) + candidates.length) % candidates.length;
          event.preventDefault();
          candidates[next]?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // Management uses a controlled dialog; return focus to the explicit opener.
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('pluginManager.settingsTitle', { name: plugin.name })}</DialogTitle>
          <DialogDescription>{t('pluginManager.settingsDescription')}</DialogDescription>
        </DialogHeader>
        <div className="plugin-settings-content">
          {plugin.settingsPanel && (
            <PluginSurface
              windows={plugin.windows}
              pluginId={plugin.id}
              entry={plugin.settingsPanel.entry}
              resourceBase={plugin.settingsPanel.resourceBase}
              services={services}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
