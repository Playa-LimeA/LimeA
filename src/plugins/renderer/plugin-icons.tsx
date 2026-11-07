import {
  Blocks,
  CircleCheck,
  CircleDashed,
  ExternalLink,
  FileText,
  Link2,
  ListTree,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldCheck,
  Unplug,
} from 'lucide-react';
import type { PluginIconName } from '@limea/plugin-api/browser';

// Static imports reuse the application's icon library without bundling its entire catalog.
const icons = {
  blocks: Blocks,
  'circle-check': CircleCheck,
  'circle-dashed': CircleDashed,
  'external-link': ExternalLink,
  'file-text': FileText,
  link: Link2,
  'list-tree': ListTree,
  'message-square': MessageSquare,
  'refresh-cw': RefreshCw,
  search: Search,
  'shield-check': ShieldCheck,
  unplug: Unplug,
} satisfies Record<PluginIconName, typeof Search>;

export const pluginIconNames = Object.freeze(Object.keys(icons) as PluginIconName[]);

export function PluginIcon({
  name,
  size = 18,
  label,
}: {
  name: PluginIconName;
  size?: 16 | 18 | 20 | 24 | undefined;
  label?: string | undefined;
}) {
  const Icon = icons[name];
  return (
    <Icon
      width={size}
      height={size}
      strokeWidth={1.75}
      style={{ display: 'block', flexShrink: 0 }}
      aria-hidden={label ? undefined : true}
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
    />
  );
}
