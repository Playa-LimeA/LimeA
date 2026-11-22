import { useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ChevronRight, Paperclip, Plus, Puzzle, Search, Sparkle, Zap } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { Input } from '../../components/ui/input';
import { conversationCommandIcons } from './conversation-command-chip';
import { ComposerPluginIcon } from './composer-mention-chip';
import { filterComposerCommands, type ComposerMenuOption } from './composer-command';

const groups = [
  { kind: 'command', icon: Zap, label: 'chat.conversationCommands.menu' },
  { kind: 'skill', icon: Sparkle, label: 'settings.skills' },
  { kind: 'plugin', icon: Puzzle, label: 'settings.plugins' },
] as const;

interface GroupStatus {
  label: string;
  retry?: () => void;
}

function ComposerAddMenuItems({
  options,
  status,
  onChoose,
}: {
  options: readonly ComposerMenuOption[];
  status: GroupStatus | undefined;
  onChoose(option: ComposerMenuOption): void;
}) {
  const { t } = useTranslation('shell');
  return (
    <>
      {options.map((option) => {
        const Icon = option.kind === 'command' ? conversationCommandIcons[option.id] : Sparkle;
        return (
          <DropdownMenu.Item
            key={option.id}
            className="composer-add-item"
            data-composer-choice
            disabled={Boolean(option.disabled)}
            aria-label={option.label}
            aria-description={
              option.kind === 'skill' ? (option.disabled ?? option.description) : undefined
            }
            textValue={option.label}
            title={option.disabled ?? option.description}
            onSelect={() => onChoose(option)}
          >
            {option.kind === 'plugin' ? (
              <ComposerPluginIcon name={option.name} className="size-icon-md" />
            ) : (
              <Icon aria-hidden="true" className="size-icon-md" />
            )}
            {option.kind === 'skill' ? (
              <span className="composer-skill-item-copy">
                <span>{option.label}</span>
                <small>{option.disabled ?? option.description}</small>
              </span>
            ) : (
              <span>{option.label}</span>
            )}
          </DropdownMenu.Item>
        );
      })}
      {status?.retry ? (
        <DropdownMenu.Item
          className="composer-add-item"
          onSelect={(event) => {
            event.preventDefault();
            status.retry?.();
          }}
        >
          <span>{status.label}</span>
        </DropdownMenu.Item>
      ) : (
        (status || !options.length) && (
          <p className="conversation-command-empty" role="status">
            {status?.label ?? t('chat.conversationCommands.noMatch')}
          </p>
        )
      )}
    </>
  );
}

function ComposerSkillSearch({
  options,
  status,
  onChoose,
  input,
}: {
  options: readonly ComposerMenuOption[];
  status: GroupStatus | undefined;
  onChoose(option: ComposerMenuOption): void;
  input: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation('shell');
  const [query, setQuery] = useState('');
  const composing = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const label = t('skills.searchPlaceholder');
  const matches = filterComposerCommands(options, query);
  const enabledItems = () =>
    list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([data-disabled])');

  function handleSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    const { key, currentTarget, nativeEvent } = event;
    // Menu typeahead must not turn search keystrokes into selection or focus movement.
    if (composing.current || nativeEvent.isComposing || nativeEvent.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (key === 'Escape' || (key === 'ArrowLeft' && currentTarget.selectionEnd === 0)) return;
    event.stopPropagation();
    if (key === 'Enter') {
      event.preventDefault();
      list.current
        ?.querySelector<HTMLElement>('[data-composer-choice]:not([data-disabled])')
        ?.click();
    } else if (key === 'ArrowDown' || (key === 'Tab' && !event.shiftKey)) {
      const first = enabledItems()?.[0];
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  return (
    <>
      <div className="composer-skill-search">
        <Search aria-hidden="true" className="size-icon-sm" />
        <Input
          ref={input}
          type="text"
          aria-label={label}
          placeholder={label}
          value={query}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={handleSearchKey}
        />
      </div>
      <div
        ref={list}
        className="composer-skill-results"
        role="menu"
        aria-label={t('settings.skills')}
        onKeyDownCapture={(event) => {
          if (
            (event.key === 'ArrowUp' && event.target === enabledItems()?.[0]) ||
            (event.key === 'Tab' && event.shiftKey)
          ) {
            event.preventDefault();
            event.stopPropagation();
            input.current?.focus();
          }
        }}
      >
        <ComposerAddMenuItems options={matches} status={status} onChoose={onChoose} />
      </div>
    </>
  );
}

export function ComposerAddMenu({
  open,
  disabled,
  options,
  status,
  onOpenChange,
  onChoose,
  onRestoreFocus,
  onPickAttachment,
}: {
  /** 打开系统选择框添加附件；未提供时入口保持禁用。 */
  onPickAttachment?: (() => void) | undefined;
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
  const skillInput = useRef<HTMLInputElement>(null);
  const skillFocused = useRef(false);
  const label = t('chat.composerAdd');
  const chooseOption = (option: ComposerMenuOption) => {
    chosen.current = onChoose(option);
  };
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
            <DropdownMenu.Item
              className="composer-add-item"
              disabled={!onPickAttachment}
              title={onPickAttachment ? undefined : t('chat.comingSoon')}
              onSelect={() => onPickAttachment?.()}
            >
              <Paperclip aria-hidden="true" className="size-icon-md" />
              <span>{t('chat.uploadAttachmentPlaceholder')}</span>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="composer-add-separator" />
            {groups.map(({ kind, icon: Icon, label }) => {
              const name = t(label);
              const choices = options.filter((option) => option.kind === kind);
              const state = kind !== 'command' ? status[kind] : undefined;
              const search = kind === 'skill';
              return (
                <DropdownMenu.Sub
                  key={kind}
                  onOpenChange={() => {
                    if (search) skillFocused.current = false;
                  }}
                >
                  <DropdownMenu.SubTrigger
                    className="composer-add-item"
                    textValue={name}
                    aria-haspopup={search ? 'dialog' : 'menu'}
                  >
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
                      role={search ? 'dialog' : 'menu'}
                      aria-orientation={search ? undefined : 'vertical'}
                      onFocus={
                        search
                          ? (event) => {
                              if (
                                !skillFocused.current &&
                                event.target === event.currentTarget &&
                                skillInput.current
                              ) {
                                skillFocused.current = true;
                                event.preventDefault();
                                skillInput.current.focus({ preventScroll: true });
                              }
                            }
                          : undefined
                      }
                      className={`ui-popover-content composer-add-menu composer-add-submenu${search ? ' composer-skill-menu' : ''}`}
                      sideOffset={6}
                      collisionPadding={8}
                    >
                      {search ? (
                        <ComposerSkillSearch
                          options={choices}
                          status={state}
                          onChoose={chooseOption}
                          input={skillInput}
                        />
                      ) : (
                        <ComposerAddMenuItems
                          options={choices}
                          status={state}
                          onChoose={chooseOption}
                        />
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
