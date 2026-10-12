import type { ChatModelOption } from '../../../shared/contracts/chat';
import { resolveModelBrand } from './model-brand';
import { ModelVendorIcon } from './model-vendor-icon';

export function ModelIcon({
  model,
  size = 'var(--ui-icon-md)',
}: {
  model: ChatModelOption | undefined;
  size?: number | string;
}) {
  const brand = model ? resolveModelBrand(model) : null;
  return (
    <span
      aria-hidden="true"
      data-model-brand={brand ?? 'unknown'}
      style={{ display: 'inline-flex', flexShrink: 0 }}
    >
      <ModelVendorIcon size={size} vendorId={brand ?? ''} />
    </span>
  );
}
