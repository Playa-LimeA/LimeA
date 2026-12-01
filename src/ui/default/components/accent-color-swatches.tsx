import type { AriaAttributes, CSSProperties } from 'react';
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { ACCENT_COLORS, type AccentColorId } from '../../../shared/contracts/appearance';

type PresetAccentColorId = Exclude<AccentColorId, 'custom'>;

interface AccentColorSwatchesProps extends Pick<
  AriaAttributes,
  'aria-labelledby' | 'aria-describedby'
> {
  value: AccentColorId | null | undefined;
  disabled?: boolean;
  onChange: (id: PresetAccentColorId) => void;
}

export function AccentColorSwatches({
  value,
  disabled = false,
  onChange,
  ...aria
}: AccentColorSwatchesProps) {
  const { t } = useTranslation('shell');
  return (
    <RadioGroupPrimitive.Root
      {...aria}
      className="settings-accent-colors"
      disabled={disabled}
      orientation="horizontal"
      value={value ?? ''}
      onValueChange={(id) => onChange(id as PresetAccentColorId)}
    >
      {ACCENT_COLORS.map((color) => {
        const label = t(`settings.accentColor_${color.id}`);
        return (
          <RadioGroupPrimitive.Item
            key={color.id}
            value={color.id}
            aria-label={label}
            className="settings-accent-swatch"
            data-selected={value === color.id ? 'true' : undefined}
            style={{ '--swatch-color': color.primary } as CSSProperties}
            title={label}
          />
        );
      })}
    </RadioGroupPrimitive.Root>
  );
}
