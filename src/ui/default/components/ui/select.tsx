import type { ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Select as SelectPrimitive } from 'radix-ui';
import { cn } from 'cn';

export interface SelectOption<Value extends string = string> {
  value: Value;
  label: ReactNode;
  description?: ReactNode;
  className?: string;
  disabled?: boolean | undefined;
}

interface SelectProps<Value extends string> {
  value?: Value | undefined;
  options: readonly SelectOption<Value>[];
  onValueChange: (value: Value) => void;
  placeholder?: string;
  icon?: ReactNode;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  title?: string;
  className?: string;
  contentClassName?: string;
  portalContainer?: HTMLElement | null;
}

/** LimeA 的统一下拉选择器：复用 Radix 键盘交互与弹层定位，样式由默认主题维护。 */
export function Select<Value extends string>({
  value,
  options,
  onValueChange,
  placeholder,
  icon,
  disabled = false,
  id,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  title,
  className,
  contentClassName,
  portalContainer,
}: SelectProps<Value>) {
  return (
    <SelectPrimitive.Root
      {...(value ? { value } : {})}
      disabled={disabled}
      onValueChange={(nextValue) => onValueChange(nextValue as Value)}
    >
      <SelectPrimitive.Trigger
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={cn('ui-select-trigger', className)}
        data-slot="select-trigger"
        disabled={disabled}
        id={id}
        title={title}
      >
        {icon && (
          <span aria-hidden="true" className="ui-select-leading-icon">
            {icon}
          </span>
        )}
        <SelectPrimitive.Value className="ui-select-value" placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown aria-hidden="true" className="ui-select-chevron" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal {...(portalContainer ? { container: portalContainer } : {})}>
        <SelectPrimitive.Content
          align="start"
          className={cn('ui-select-content', contentClassName)}
          collisionPadding={8}
          data-slot="select-content"
          position="popper"
          sideOffset={4}
        >
          <SelectPrimitive.Viewport className="ui-select-viewport" data-slot="select-viewport">
            {options.map((option) => (
              <SelectPrimitive.Item
                className={cn(
                  'ui-select-item',
                  option.description && 'ui-select-item-with-description',
                  option.className,
                )}
                data-slot="select-item"
                disabled={option.disabled ?? false}
                key={option.value}
                value={option.value}
              >
                <span className="ui-select-item-copy">
                  <SelectPrimitive.ItemText className="ui-select-item-label">
                    {option.label}
                  </SelectPrimitive.ItemText>
                  {option.description && (
                    <span className="ui-select-item-description">{option.description}</span>
                  )}
                </span>
                <SelectPrimitive.ItemIndicator className="ui-select-item-indicator">
                  <Check aria-hidden="true" className="size-icon-sm" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
