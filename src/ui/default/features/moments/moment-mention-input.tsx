import { useImperativeHandle, useRef, type Ref } from 'react';
import * as Mention from '@diceui/mention';
import { useTranslation } from 'react-i18next';
import type { CharacterSummary } from '../../../../shared/contracts/character-library';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';

export function selectedMomentMentions(members: CharacterSummary[], ids: string[], text: string) {
  return [...new Set(ids)].filter((id) =>
    members.some((member) => member.characterId === id && text.includes('@' + member.name)),
  );
}

export function MomentMentionInput({
  members,
  ids,
  onIdsChange,
  text,
  onTextChange,
  label,
  placeholder,
  maxLength,
  rows,
  disabled,
  inputRef,
  autoFocus,
}: {
  members: CharacterSummary[];
  ids: string[];
  onIdsChange(ids: string[]): void;
  text: string;
  onTextChange(text: string): void;
  label: string;
  placeholder: string;
  maxLength: number;
  rows: number;
  disabled: boolean;
  inputRef?: Ref<HTMLTextAreaElement>;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation('shell');
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(inputRef, () => field.current!, []);
  return (
    <Mention.Root
      value={ids}
      onValueChange={onIdsChange}
      inputValue={text}
      onInputValueChange={(value) => {
        const bounded = value.slice(0, maxLength);
        // Mention insertion writes directly to the DOM, including when text is already full.
        if (field.current && field.current.value !== bounded) field.current.value = bounded;
        onTextChange(bounded);
      }}
      onFilter={(values, term) => {
        const query = term.trim().toLocaleLowerCase();
        return values.filter((value) => {
          const name = members.find((card) => card.characterId === value)?.name ?? value;
          return name.toLocaleLowerCase().includes(query);
        });
      }}
      loop
    >
      <Mention.Input asChild aria-label={label} placeholder={placeholder} maxLength={maxLength}>
        <textarea
          ref={field}
          autoFocus={autoFocus}
          disabled={disabled}
          rows={rows}
          onPasteCapture={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (disabled) return;
            const input = event.currentTarget;
            const capacity = Math.max(
              0,
              maxLength - input.value.length + input.selectionEnd - input.selectionStart,
            );
            input.setRangeText(
              event.clipboardData.getData('text/plain').slice(0, capacity),
              input.selectionStart,
              input.selectionEnd,
              'end',
            );
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }}
          onKeyDownCapture={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
          }}
        />
      </Mention.Input>
      <Mention.Portal>
        <Mention.Content
          className="mom-mention-list"
          sideOffset={6}
          aria-label={t('moments.mention')}
        >
          {members.map((card) => (
            <Mention.Item
              key={card.characterId}
              className="mom-mention-item"
              value={card.characterId}
              label={card.name}
            >
              <CharacterAvatar
                className="mom-avatar tiny"
                src={characterAvatarUrl({ mode: 'custom', avatar: card.avatar })}
                fallback={card.name.slice(0, 1)}
              />
              {card.name}
            </Mention.Item>
          ))}
        </Mention.Content>
      </Mention.Portal>
    </Mention.Root>
  );
}
