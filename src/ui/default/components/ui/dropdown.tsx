import { useState, type ReactNode } from 'react';
import {
  Button,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Separator,
  composeRenderProps,
  type ButtonProps,
  type MenuItemProps,
  type MenuTriggerProps,
  type PopoverProps,
} from 'react-aria-components';

export interface DropdownProps extends Omit<MenuTriggerProps, 'isOpen' | 'onOpenChange'> {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** 移植自 LimeAui 的 Dropdown：基于 react-aria-components 的菜单根，负责受控与内部开关状态。 */
export function Dropdown({
  children,
  open,
  defaultOpen = false,
  onOpenChange,
  ...rest
}: DropdownProps) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  return (
    <MenuTrigger
      isOpen={open ?? innerOpen}
      onOpenChange={(next) => {
        if (open === undefined) setInnerOpen(next);
        onOpenChange?.(next);
      }}
      {...rest}
    >
      {children}
    </MenuTrigger>
  );
}

export function DropdownTrigger({ className, ...rest }: ButtonProps) {
  return (
    <Button className={['lui-dropdown-trigger', className].filter(Boolean).join(' ')} {...rest} />
  );
}

export interface DropdownMenuProps extends Omit<PopoverProps, 'children'> {
  children: ReactNode;
  'aria-label': string;
  appearance?: 'default' | 'composer';
  menuClassName?: string;
}

export function DropdownMenu({
  children,
  className,
  menuClassName,
  appearance = 'default',
  placement = 'bottom start',
  offset,
  'aria-label': label,
  ...rest
}: DropdownMenuProps) {
  return (
    <Popover
      className={composeRenderProps(className, (name) =>
        ['lui-dropdown-popover', name].filter(Boolean).join(' '),
      )}
      data-appearance={appearance}
      aria-label={label}
      placement={placement}
      {...(offset !== undefined ? { offset } : appearance === 'composer' ? { offset: 5 } : {})}
      {...rest}
    >
      <Menu
        aria-label={label}
        className={['lui-dropdown-menu', menuClassName].filter(Boolean).join(' ')}
      >
        {children}
      </Menu>
    </Popover>
  );
}

export function DropdownItem({ className, ...rest }: MenuItemProps) {
  return (
    <MenuItem
      className={composeRenderProps(className, (name) =>
        ['lui-dropdown-item', name].filter(Boolean).join(' '),
      )}
      {...rest}
    />
  );
}

export function DropdownDivider({ className }: { className?: string }) {
  return <Separator className={['lui-dropdown-divider', className].filter(Boolean).join(' ')} />;
}
