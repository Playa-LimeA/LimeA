import { createPortal } from 'react-dom';
import type { ReactPortal } from 'react';
import type { SettingsControl, SettingsControls } from '@limea/plugin-api/browser';
import { Button } from '../../ui/default/components/ui/button';
import { Select } from '../../ui/default/components/ui/select';
import { Slider } from '../../ui/default/components/ui/slider';
import { Switch } from '../../ui/default/components/ui/switch';
import { PluginIcon, pluginIconNames } from './plugin-icons';

function validate(control: SettingsControl) {
  const name =
    control.type === 'icon' ? control.name : control.type === 'button' ? control.icon : undefined;
  if (
    (control.type === 'icon' || name !== undefined) &&
    (name === undefined || !pluginIconNames.includes(name))
  )
    throw new Error('plugin-icon-unknown');
  if (
    control.type === 'icon' &&
    control.size !== undefined &&
    ![16, 18, 20, 24].includes(control.size)
  )
    throw new Error('plugin-icon-size-invalid');
}

function Control({ control, signal }: { control: SettingsControl; signal: AbortSignal }) {
  if (control.type === 'icon')
    return <PluginIcon name={control.name} size={control.size} label={control.label} />;
  const active = () => !signal.aborted && !control.disabled;
  switch (control.type) {
    case 'button':
      return (
        <Button
          type="button"
          variant={control.variant ?? 'outline'}
          disabled={control.disabled}
          onClick={() => active() && control.onPress()}
        >
          {control.icon && <PluginIcon name={control.icon} size={16} />}
          {control.label}
        </Button>
      );
    case 'switch':
      return (
        <Switch
          aria-label={control.label}
          checked={control.checked}
          disabled={control.disabled}
          onCheckedChange={(value) => active() && control.onCheckedChange(value)}
        />
      );
    case 'select':
      return (
        <Select
          aria-label={control.label}
          value={control.value}
          options={control.options}
          disabled={control.disabled ?? false}
          onValueChange={(value) => active() && control.onValueChange(value)}
        />
      );
    case 'slider':
      return (
        <Slider
          aria-label={control.label}
          aria-valuetext={control.valueText}
          value={[control.value]}
          min={control.min}
          max={control.max}
          step={control.step}
          disabled={control.disabled ?? false}
          onValueChange={([value]) =>
            active() && value !== undefined && control.onValueChange(value)
          }
          onValueCommit={([value]) =>
            active() && value !== undefined && control.onValueCommit(value)
          }
        />
      );
  }
}

/** Native slots keep plugin layout isolated while host controls retain global theme styles.
 * Portals preserve the surrounding dialog's React/Radix context and focus handling.
 */
export function createSettingsControls(
  host: HTMLElement,
  shadow: ShadowRoot,
  signal: AbortSignal,
  render: (portals: ReactPortal[]) => void,
): SettingsControls {
  const entries = new Map<
    string,
    { node: HTMLElement; slot: HTMLSlotElement; portal: ReactPortal }
  >();
  const publish = () => render([...entries.values()].map((entry) => entry.portal));
  signal.addEventListener(
    'abort',
    () => {
      for (const { node, slot } of entries.values()) {
        node.remove();
        slot.remove();
      }
      entries.clear();
      publish();
    },
    { once: true },
  );
  return {
    icons: pluginIconNames,
    mount(container, control) {
      signal.throwIfAborted();
      if (!shadow.contains(container)) throw new Error('控件挂载点必须位于当前插件设置内');
      validate(control);
      const id = `plugin-control-${crypto.randomUUID()}`;
      const slot = document.createElement('slot');
      slot.name = id;
      const node = document.createElement('span');
      node.slot = id;
      node.dataset.pluginSettingsControl = control.type;
      if (control.type === 'icon')
        node.style.cssText =
          'display:inline-flex;width:max-content;vertical-align:middle;line-height:0';
      host.append(node);
      container.append(slot);
      const entry = {
        node,
        slot,
        portal: createPortal(<Control control={control} signal={signal} />, node, id),
      };
      entries.set(id, entry);
      publish();
      return {
        update(next) {
          if (signal.aborted || !entries.has(id)) return;
          if (next.type !== control.type) throw new Error('控件更新不能更改类型');
          validate(next);
          entry.portal = createPortal(<Control control={next} signal={signal} />, node, id);
          publish();
        },
        destroy() {
          if (!entries.delete(id)) return;
          node.remove();
          slot.remove();
          publish();
        },
      };
    },
  };
}
