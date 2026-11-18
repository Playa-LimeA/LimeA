import { useRef } from 'react';
import { ChevronRight, Paperclip, Plus, Puzzle, Sparkle, Zap } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { conversationCommandIcons } from './conversation-command-chip';
import { ComposerPluginIcon } from './composer-mention-chip';
import type { ComposerMenuOption } from './composer-command';

const groups = [
  { kind: 'command', icon: Zap, label: 'chat.conversationCommands.menu' },
  { kind: 'skill', icon: Sparkle, label: 'settings.skills' },
  { kind: 'plugin', icon: Puzzle, label: 'settings.plugins' },
] as const;

interface GroupStatus {
  label: string;
  retry?: () => void;
}

export function ComposerAddMenu({
  open,
  disabled,
  options,
  status,
  onOpenChange,
  onChoose,
  onRestoreFocus,
}: {
  open: boolean;
  disabled: boolean;
  options: readonly ComposerMenuOption[];
  status: Partial<Record<'skill' | 'plugin', GroupStatus>>;
  onOpenChange(open: boolean): void;
  onChoose(option: ComposerMenuOption): boolean;
  onRestoreFocus(): void;
}) {
  const { t } = useTranslation('shell');
  const chosen = useRef(false);
  const label = t('chat.composerAdd');
  return (
    <div className="cy-composer__prefix-actions">
      <DropdownMenu.Root
        modal={false}
        open={open && !disabled}
        onOpenChange={(next) => {
          if (next) chosen.current = false;
          onOpenChange(next);
        }}
      >
        <DropdownMenu.Trigger asChild disabled={disabled}>
          <button
            type="button"
            className="cy-composer__icon-button composer-add-trigger"
            aria-label={label}
            title={label}
          >
            <Plus aria-hidden="true" className="size-icon-lg" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            aria-label={label}
            className="ui-popover-content composer-add-menu"
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            onCloseAutoFocus={(event) => {
              if (chosen.current) {
                event.preventDefault();
                onRestoreFocus();
              }
            }}
          >
            <DropdownMenu.Item className="composer-add-item" disabled title={t('chat.comingSoon')}>
              <Paperclip aria-hidden="true" className="size-icon-md" />
              <span>{t('chat.uploadAttachmentPlaceholder')}</span>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="composer-add-separator" />
            {groups.map(({ kind, icon: Icon, label }) => {
              const name = t(label);
              const choices = options.filter((option) => option.kind === kind);
              const state = kind !== 'command' ? status[kind] : undefined;
              return (
                <DropdownMenu.Sub key={kind}>
                  <DropdownMenu.SubTrigger className="composer-add-item" textValue={name}>
                    <Icon aria-hidden="true" className="size-icon-md" />
                    <span>{name}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="size-icon-sm composer-add-chevron"
                    />
                  </DropdownMenu.SubTrigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.SubContent
                      aria-label={name}
                      className="ui-popover-content composer-add-menu composer-add-submenu"
                      sideOffset={6}
                      collisionPadding={8}
                    >
                      {choices.map((option) => {
                        const OptionIcon =
                          option.kind === 'command' ? conversationCommandIcons[option.id] : Sparkle;
                        return (
                          <DropdownMenu.Item
                            key={option.id}
                            className="composer-add-item"
                            disabled={Boolean(option.disabled)}
                            textValue={option.label}
                            title={option.disabled ?? option.description}
                            onSelect={() => {
                              chosen.current = onChoose(option);
                            }}
                          >
                            {option.kind === 'plugin' ? (
                              <ComposerPluginIcon name={option.name} className="size-icon-md" />
                            ) : (
                              <OptionIcon aria-hidden="true" className="size-icon-md" />
                            )}
                            <span>{option.label}</span>
                          </DropdownMenu.Item>
                        );
                      })}
                      {state?.retry ? (
                        <DropdownMenu.Item
                          className="composer-add-item"
                          onSelect={(event) => {
                            event.preventDefault();
                            state.retry?.();
                          }}
                        >
                          <span>{state.label}</span>
                        </DropdownMenu.Item>
                      ) : (
                        (state || !choices.length) && (
                          <p className="conversation-command-empty" role="status">
                            {state?.label ?? t('chat.conversationCommands.noMatch')}
                          </p>
                        )
                      )}
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
              );
            })}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
