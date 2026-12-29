import { PickComputer } from './computer/computer-ui';
import { Monitor } from 'lucide-react';
import { useContext, useCallback, useRef, useState, type KeyboardEvent } from 'react';
import { Input, Menu, Popover, SearchField, SubmenuTrigger } from 'react-aria-components';
import { ChevronRight, Paperclip, Plus, Puzzle, Search, Sparkle, Square, Zap } from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import {
  Dropdown,
  DropdownDivider,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from '../../components/ui/dropdown';
import { ComposerOptionIcon } from './composer-mention-chip';
import { filterComposerCommands, type ComposerMenuOption } from './composer-command';

const groups = [
  { kind: 'command', icon: Zap, illustration: 'tools', label: 'chat.conversationCommands.menu' },
  { kind: 'skill', icon: Sparkle, illustration: 'skill', label: 'settings.skills' },
  { kind: 'plugin', icon: Puzzle, illustration: 'plugins', label: 'settings.plugins' },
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
        const description = option.disabled ?? option.description;
        const searchText =
          option.kind === 'skill'
            ? [option.label, option.id, option.description].filter(Boolean).join(' ')
            : option.label;
        return (
          <DropdownItem
            key={option.id}
            id={option.id}
            className="composer-add-item"
            isDisabled={Boolean(option.disabled)}
            textValue={searchText}
            aria-label={option.label}
            onAction={() => onChoose(option)}
          >
            <ComposerOptionIcon option={option} />
            <span title={description}>{option.label}</span>
          </DropdownItem>
        );
      })}
      {status ? (
        <DropdownItem
          id="group-status"
          className="composer-add-item"
          textValue={status.label}
          isDisabled={!status.retry}
          shouldCloseOnSelect={!status.retry}
          onAction={() => status.retry?.()}
        >
          <span className="composer-add-status">{status.label}</span>
        </DropdownItem>
      ) : (
        !options.length && (
          <DropdownItem
            id="group-empty"
            className="composer-add-item"
            textValue={t('chat.conversationCommands.noMatch')}
            isDisabled
          >
            <span className="composer-add-status">{t('chat.conversationCommands.noMatch')}</span>
          </DropdownItem>
        )
      )}
    </>
  );
}

function ComposerSkillMenu({
  label,
  options,
  status,
  onChoose,
}: {
  label: string;
  options: readonly ComposerMenuOption[];
  status: GroupStatus | undefined;
  onChoose(option: ComposerMenuOption): void;
}) {
  const { t } = useTranslation('shell');
  const composing = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const focusTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const searchLabel = t('skills.searchPlaceholder');
  const matches = filterComposerCommands(options, query);
  const enabledItems = () =>
    list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])');

  // 子菜单挂载后再延迟聚焦搜索框，等外层菜单的焦点范围稳定，避免它按失焦关闭。
  const setSearchInput = useCallback((node: HTMLInputElement | null) => {
    search.current = node;
    if (focusTimer.current) clearTimeout(focusTimer.current);
    if (node) {
      focusTimer.current = setTimeout(() => node.focus({ preventScroll: true }), 60);
    }
  }, []);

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
      const first = matches.find((option) => !option.disabled);
      if (first) onChoose(first);
    } else if (key === 'ArrowDown' || (key === 'Tab' && !event.shiftKey)) {
      const first = enabledItems()?.[0];
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  return (
    <Popover
      placement="end top"
      offset={5}
      containerPadding={8}
      maxHeight={320}
      aria-label={label}
      data-appearance="composer"
      className="lui-dropdown-popover composer-add-submenu composer-skill-menu"
    >
      <SearchField aria-label={searchLabel} className="composer-skill-search">
        <Search size={15} aria-hidden="true" />
        <Input
          ref={setSearchInput}
          type="text"
          value={query}
          placeholder={searchLabel}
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
      </SearchField>
      <div
        className="composer-skill-list"
        onKeyDownCapture={(event) => {
          if (event.key === 'ArrowUp' && event.target !== enabledItems()?.[0]) return;
          if (event.key !== 'ArrowUp' && !(event.key === 'Tab' && event.shiftKey)) return;
          event.preventDefault();
          event.stopPropagation();
          search.current?.focus();
        }}
      >
        <Menu ref={list} aria-label={label} className="lui-dropdown-menu composer-skill-results">
          <ComposerAddMenuItems options={matches} status={status} onChoose={onChoose} />
        </Menu>
      </div>
    </Popover>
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
  stopLabel,
  onStop,
}: {
  /** 打开系统选择框添加附件；未提供时入口保持禁用。 */
  onPickAttachment?: (() => void) | undefined;
  stopLabel?: string | undefined;
  onStop?: (() => void) | undefined;
  open: boolean;
  disabled: boolean;
  options: readonly ComposerMenuOption[];
  status: Partial<Record<'skill' | 'plugin', GroupStatus>>;
  onOpenChange(open: boolean): void;
  onChoose(option: ComposerMenuOption): boolean;
  onRestoreFocus(): void;
}) {
  const { t } = useTranslation('shell');
  const pickComputer = useContext(PickComputer);
  const chosen = useRef(false);
  const label = t('chat.composerAdd');
  const groupChoices = groups.map((group) => ({
    ...group,
    items: options.filter((option) => option.kind === group.kind),
  }));
  const chooseOption = (option: ComposerMenuOption) => {
    chosen.current = onChoose(option);
  };
  return (
    <div className="cy-composer__prefix-actions">
      <Dropdown
        open={open && !disabled}
        onOpenChange={(next) => {
          if (next) chosen.current = false;
          onOpenChange(next);
          if (!next && chosen.current) {
            chosen.current = false;
            // 菜单关闭时 react-aria 会把焦点还给触发器，这里改回编辑器。
            requestAnimationFrame(() => requestAnimationFrame(onRestoreFocus));
          }
        }}
      >
        <DropdownTrigger
          className="cy-composer__icon-button composer-add-trigger"
          aria-label={label}
          isDisabled={disabled}
        >
          <Plus aria-hidden="true" className="size-icon-lg" />
        </DropdownTrigger>
        <DropdownMenu
          aria-label={label}
          appearance="composer"
          className="composer-add-menu"
          placement="top start"
          maxHeight={320}
        >
          <DropdownItem
            id="attachment"
            className="composer-add-item"
            isDisabled={!onPickAttachment}
            textValue={t('chat.uploadAttachmentPlaceholder')}
            onAction={() => onPickAttachment?.()}
          >
            <ScrapbookIcon
              name="attach-file"
              fallback={Paperclip}
              aria-hidden="true"
              className="size-icon-md"
            />
            <span title={onPickAttachment ? undefined : t('chat.comingSoon')}>
              {t('chat.uploadAttachmentPlaceholder')}
            </span>
          </DropdownItem>
          {pickComputer && (
            <DropdownItem
              id="computer"
              className="composer-add-item"
              textValue={t('settings.computerControl')}
              onAction={pickComputer}
            >
              <Monitor className="size-icon-md" />
              <span>{t('settings.computerControl')}</span>
            </DropdownItem>
          )}
          <DropdownDivider />
          {groupChoices.map(({ kind, icon, illustration, label: groupLabel, items }) => {
            const name = t(groupLabel);
            const groupStatus = kind === 'command' ? undefined : status[kind];
            return (
              <SubmenuTrigger key={kind} delay={150}>
                <DropdownItem id={kind} className="composer-add-item" textValue={name}>
                  <ScrapbookIcon name={illustration} fallback={icon} className="size-icon-md" />
                  <span>{name}</span>
                  <ChevronRight aria-hidden="true" className="size-icon-sm composer-add-chevron" />
                </DropdownItem>
                {kind === 'skill' ? (
                  <ComposerSkillMenu
                    label={name}
                    options={items}
                    status={groupStatus}
                    onChoose={chooseOption}
                  />
                ) : (
                  <DropdownMenu
                    aria-label={name}
                    appearance="composer"
                    className="composer-add-submenu"
                    placement="end top"
                    offset={5}
                    containerPadding={8}
                    maxHeight={320}
                  >
                    <ComposerAddMenuItems
                      options={items}
                      status={groupStatus}
                      onChoose={chooseOption}
                    />
                  </DropdownMenu>
                )}
              </SubmenuTrigger>
            );
          })}
          {stopLabel && onStop && (
            <>
              <DropdownDivider />
              <DropdownItem
                id="stop"
                className="composer-add-item"
                textValue={stopLabel}
                onAction={onStop}
              >
                <ScrapbookIcon name="stop-reply" fallback={Square} className="size-icon-md" />
                <span>{stopLabel}</span>
              </DropdownItem>
            </>
          )}
        </DropdownMenu>
      </Dropdown>
    </div>
  );
}
