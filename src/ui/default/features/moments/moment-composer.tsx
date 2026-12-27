import { useRef, useState } from 'react';
import { AtSign, Send } from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { CharacterSummary } from '../../../../shared/contracts/character-library';
import { MomentMentionInput, selectedMomentMentions } from './moment-mention-input';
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
    if (busy || !text.trim() || text.length > 2000) return;
    const mentions = selectedMomentMentions(members, ids, text);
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
      <MomentMentionInput
        key={revision}
        members={members}
        ids={ids}
        onIdsChange={setIds}
        text={text}
        onTextChange={setText}
        label={t('moments.draft')}
        placeholder={t('moments.draft')}
        maxLength={2000}
        rows={2}
        disabled={busy}
        inputRef={input}
      />
      <div className="mom-composer-tools">
        <button
          type="button"
          className="mom-action"
          disabled={busy || !members.length}
          onClick={startMention}
        >
          <ScrapbookIcon name="mention" fallback={AtSign} />
          {t('moments.mention')}
        </button>
        <Button
          type="button"
          size="sm"
          onClick={() => void submit()}
          disabled={busy || !text.trim() || text.length > 2000}
        >
          <ScrapbookIcon name="send-message" fallback={Send} />
          {t('moments.send')}
        </Button>
      </div>
    </div>
  );
}
