import { useRef, useState } from 'react';
import * as Mention from '@diceui/mention';
import { AtSign, Send } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterSummary } from '../../../../shared/contracts/character-library';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { Button } from '../../components/ui/button';

export function MomentComposer({
  members,
  onPublish,
  busy,
}: {
  members: CharacterSummary[];
  busy: boolean;
  onPublish: (id: string, text: string, ids: string[]) => Promise<boolean>;
}) {
  const { t } = useTranslation('shell');
  const [text, setText] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const attempt = useRef<{ payload: string; id: string } | null>(null);
  function startMention() {
    const field = input.current;
    if (!field) return;
    field.focus();
    const prefix =
      field.selectionStart > 0 && !/\s/.test(field.value[field.selectionStart - 1]!) ? ' @' : '@';
    field.setRangeText(prefix, field.selectionStart, field.selectionEnd, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  async function submit() {
    const mentions = members
      .filter((member) => ids.includes(member.characterId) && text.includes('@' + member.name))
      .map((member) => member.characterId);
    const payload = JSON.stringify([text, mentions]);
    if (attempt.current?.payload !== payload)
      attempt.current = { payload, id: crypto.randomUUID() };
    if (!(await onPublish(attempt.current.id, text, mentions))) return;
    attempt.current = null;
    setText('');
    setIds([]);
    setRevision(revision + 1);
  }
  return (
    <div className="mom-composer">
      <Mention.Root
        key={revision}
        value={ids}
        onValueChange={setIds}
        inputValue={text}
        onInputValueChange={setText}
        onFilter={(values, term) => {
          const query = term.trim().toLocaleLowerCase();
          return values.filter((value) => {
            const name = members.find((card) => card.characterId === value)?.name ?? value;
            return name.toLocaleLowerCase().includes(query);
          });
        }}
        loop
      >
        <Mention.Input
          asChild
          aria-label={t('moments.draft')}
          placeholder={t('moments.draft')}
          maxLength={2000}
        >
          <textarea
            ref={input}
            disabled={busy}
            rows={2}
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
      <div className="mom-composer-tools">
        <button
          type="button"
          className="mom-action"
          disabled={busy || !members.length}
          onClick={startMention}
        >
          <AtSign />
          {t('moments.mention')}
        </button>
        <Button
          type="button"
          size="sm"
          onClick={() => void submit()}
          disabled={busy || !text.trim()}
        >
          <Send />
          {t('moments.send')}
        </Button>
      </div>
    </div>
  );
}
