import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import * as Mention from '@diceui/mention';
import { ArrowUp, AtSign, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import {
  teamGroupMentionLimit,
  type TeamGroupAudience,
} from '../../../../shared/contracts/team-group';
import { TeamAvatar, type TeamPerson } from './team-conversations';
import {
  editGroupDraftText,
  groupDraftAudience,
  replaceGroupDraftText,
  type GroupTarget,
  type TeamGroupDraft,
  type TeamGroupReplyDefaults,
} from './team-group-draft';

const noValues: string[] = [];
// 与后端 team-groups 的 UTF-8 字节上限一致；UTF-16 长度只会小于等于字节数。
const maxBytes = 1_048_576;
const encoder = new TextEncoder();

function utf8Bytes(text: string) {
  return encoder.encode(text).length;
}

// 按码点截断到字节预算内，不拆开代理对。
function takeUtf8Bytes(text: string, budget: number) {
  let used = 0;
  let end = 0;
  for (const char of text) {
    const size = utf8Bytes(char);
    if (used + size > budget) break;
    used += size;
    end += char.length;
  }
  return text.slice(0, end);
}

interface MemberChoice extends TeamPerson {
  position?: string;
}

interface TeamGroupComposerProps {
  name: string;
  members: MemberChoice[];
  eligibleMemberIds: string[];
  defaults: TeamGroupReplyDefaults;
  draft: TeamGroupDraft;
  disabled: boolean;
  guidanceMode?: boolean;
  promptFocus: number;
  onDraft: (draft: TeamGroupDraft) => void;
  onSend: (audience: TeamGroupAudience) => void;
}

export function TeamGroupComposer({
  name,
  members,
  eligibleMemberIds,
  defaults,
  draft,
  disabled,
  guidanceMode = false,
  promptFocus,
  onDraft,
  onSend,
}: TeamGroupComposerProps) {
  const { t } = useTranslation('shell');
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const [menu, setMenu] = useState({ version: draft.inputVersion, open: false });
  const open = !guidanceMode && menu.version === draft.inputVersion && menu.open;
  const current = useRef(draft);
  const caret = useRef(0);
  const caretAfterReset = useRef<number | null>(null);
  const nativeCaret = useRef<number | null>(null);
  const deleteKey = useRef<{ key: string; start: number; end: number } | null>(null);
  const lastEdit = useRef<{ before: TeamGroupDraft; caret: number; text: string } | null>(null);
  const previousFocus = useRef(promptFocus);
  useLayoutEffect(() => {
    current.current = draft;
  }, [draft]);
  useLayoutEffect(() => {
    const position = caretAfterReset.current;
    if (position === null) return;
    caretAfterReset.current = null;
    input.current?.focus({ preventScroll: true });
    input.current?.setSelectionRange(position, position);
  }, [draft.inputVersion]);
  useLayoutEffect(() => {
    if (promptFocus === previousFocus.current) return;
    previousFocus.current = promptFocus;
    input.current?.focus();
  }, [promptFocus]);

  const audience = guidanceMode
    ? ({ kind: 'none' } as const)
    : groupDraftAudience(draft, eligibleMemberIds, defaults);
  const recipients =
    audience.kind === 'members'
      ? audience.memberIds
      : audience.kind === 'default'
        ? audience.expectedMemberIds
        : [];
  const invalidMember =
    audience.kind === 'members' && recipients.some((id) => !eligibleMemberIds.includes(id));
  const unavailableEveryone = audience.kind === 'everyone' && !audience.expectedMemberIds.length;
  const tooLarge = utf8Bytes(draft.text) > maxBytes;
  const tooMany = audience.kind === 'members' && recipients.length > teamGroupMentionLimit;
  let delivery: string = guidanceMode
    ? t('chat.team.groupChat.guidanceDelivery')
    : t('chat.team.groupChat.postOnly');
  if (audience.kind === 'everyone')
    delivery = t('chat.team.groupChat.postEveryone', { count: audience.expectedMemberIds.length });
  else if (
    audience.kind === 'default' &&
    defaults.replyMode.kind === 'everyone' &&
    recipients.length
  )
    delivery = t('chat.team.groupChat.postEveryone', { count: recipients.length });
  else if (
    audience.kind === 'default' &&
    defaults.replyMode.kind === 'auto' &&
    recipients.length > 1
  )
    delivery = t('chat.team.groupChat.postAuto');
  else if (recipients.length === 1) {
    const member = members.find((member) => member.id === recipients[0]);
    delivery = t('chat.team.groupChat.postMember', {
      name: member?.name ?? draft.quote?.member?.name ?? t('chat.team.unavailableMember'),
    });
  } else if (recipients.length)
    delivery = t('chat.team.groupChat.postMembers', { count: recipients.length });
  const problem = guidanceMode
    ? tooLarge
      ? t('chat.team.groupChat.inputTooLarge')
      : null
    : invalidMember
      ? t('chat.team.groupChat.invalidMember')
      : unavailableEveryone
        ? t('chat.team.groupChat.noRecipients')
        : tooMany
          ? t('chat.team.groupChat.tooMany', { count: teamGroupMentionLimit })
          : tooLarge
            ? t('chat.team.groupChat.inputTooLarge')
            : null;
  const canSend = !disabled && !problem && !!draft.text.trim();
  const allLabel = t('chat.team.groupChat.everyone');
  const choices = guidanceMode
    ? []
    : [
        ...(members.length
          ? [{ key: 'everyone', name: allLabel, target: { kind: 'everyone' } as const }]
          : []),
        ...members.map((member) => ({
          key: 'member:' + member.id,
          name: member.name,
          member,
          target: { kind: 'member' as const, id: member.id },
        })),
      ];

  function update(next: TeamGroupDraft) {
    current.current = next;
    onDraft(next);
  }

  function textChanged(text: string) {
    const before = current.current;
    const cursor = caret.current;
    const deletion = deleteKey.current;
    const removed = before.text.length - text.length;
    const after =
      nativeCaret.current ??
      (deletion && removed > 0
        ? deletion.start === deletion.end && deletion.key === 'Backspace'
          ? Math.max(0, deletion.start - removed)
          : deletion.start
        : text.length);
    nativeCaret.current = null;
    deleteKey.current = null;
    caret.current = after;
    lastEdit.current = { before, caret: cursor, text };
    if (text !== before.text) update(editGroupDraftText(before, text, after));
  }

  function selectTarget(target: GroupTarget, label: string) {
    const edit = lastEdit.current;
    lastEdit.current = null;
    if (guidanceMode || !edit) return;
    const start = edit.before.text.lastIndexOf('@', edit.caret);
    const mention = '@' + label;
    const added = mention + ' ';
    if (
      start < 0 ||
      edit.text !== edit.before.text.slice(0, start) + added + edit.before.text.slice(edit.caret)
    )
      return;
    caret.current = start + added.length;
    update(replaceGroupDraftText(edit.before, start, edit.caret, added, target, mention.length));
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    const { key, currentTarget } = event;
    caret.current = currentTarget.selectionStart;
    deleteKey.current =
      key === 'Backspace' || key === 'Delete'
        ? { key, start: currentTarget.selectionStart, end: currentTarget.selectionEnd }
        : null;
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (key !== 'Enter' || event.shiftKey || open) return;
    event.preventDefault();
    if (canSend) {
      caretAfterReset.current = 0;
      onSend(audience);
    }
  }

  return (
    <form
      className="team-compose team-group-compose"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend && !composing.current) onSend(audience);
      }}
    >
      {!guidanceMode && draft.quote && (
        <div className="team-group-quoted-draft">
          <span className="team-group-quote">
            <span>
              {draft.quote.member?.name ??
                t(
                  draft.quote.scheduled
                    ? 'chat.team.groupChat.scheduleSource'
                    : 'chat.team.groupChat.you',
                )}
            </span>
            <span>{draft.quote.text}</span>
          </span>
          {draft.quoteDelivery === 'member' && draft.quote.member && !draft.mentions.length && (
            <button
              type="button"
              className="team-group-text-button"
              onClick={() =>
                update({ ...draft, quoteDelivery: 'silent', revision: draft.revision + 1 })
              }
            >
              {t('chat.team.groupChat.removeQuotedTarget')}
            </button>
          )}
          <button
            type="button"
            className="team-group-icon-button"
            aria-label={t('chat.team.groupChat.removeQuote')}
            title={t('chat.team.groupChat.removeQuote')}
            onClick={() =>
              update({
                ...draft,
                quote: null,
                quoteDelivery: 'default',
                revision: draft.revision + 1,
              })
            }
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}
      <div className="team-compose-box">
        <Mention.Root
          key={draft.inputVersion}
          className="team-group-mention-root"
          inputValue={draft.text}
          value={noValues}
          open={open}
          onInputValueChange={textChanged}
          onValueChange={(values) => {
            const chosen = choices.find((choice) => choice.key === values.at(-1));
            if (chosen) selectTarget(chosen.target, chosen.name);
          }}
          onOpenChange={(open) =>
            setMenu({ version: draft.inputVersion, open: !guidanceMode && open })
          }
          onFilter={(keys, term) => {
            const query = term.trim().toLocaleLowerCase();
            return keys.filter((key) =>
              choices
                .find((choice) => choice.key === key)
                ?.name.toLocaleLowerCase()
                .includes(query),
            );
          }}
          loop
        >
          <Mention.Input
            asChild
            aria-label={t('chat.team.messageTo', { name })}
            aria-describedby="team-group-delivery"
            placeholder={t(
              guidanceMode ? 'chat.team.groupChat.guidancePlaceholder' : 'chat.team.messageTo',
              { name },
            )}
          >
            <textarea
              ref={input}
              rows={1}
              value={draft.text}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDownCapture={handleKey}
              onChangeCapture={(event) => {
                nativeCaret.current = event.currentTarget.selectionStart;
              }}
              onSelect={(event) => {
                caret.current = event.currentTarget.selectionStart;
              }}
              onClick={(event) => {
                caret.current = event.currentTarget.selectionStart;
              }}
              onPaste={(event) => {
                const field = event.currentTarget;
                const before = current.current;
                const { selectionStart, selectionEnd } = field;
                const available =
                  maxBytes -
                  utf8Bytes(before.text) +
                  utf8Bytes(before.text.slice(selectionStart, selectionEnd));
                const pasted = takeUtf8Bytes(
                  event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'),
                  Math.max(0, available),
                );
                event.preventDefault();
                if (!pasted) return;
                lastEdit.current = null;
                caret.current = selectionStart + pasted.length;
                caretAfterReset.current = caret.current;
                update({
                  ...replaceGroupDraftText(before, selectionStart, selectionEnd, pasted),
                  inputVersion: before.inputVersion + 1,
                });
              }}
            />
          </Mention.Input>
          <Mention.Portal>
            <Mention.Content
              className="team-group-mention-menu"
              side="top"
              align="start"
              sideOffset={12}
              aria-label={t('chat.team.groupChat.mention')}
            >
              {choices.map((choice) => {
                const member = 'member' in choice ? choice.member : undefined;
                const sameName = members.filter((peer) => peer.name === choice.name).length > 1;
                return (
                  <Mention.Item
                    className="team-group-mention-option"
                    key={choice.key}
                    value={choice.key}
                    label={choice.name}
                  >
                    {member ? (
                      <TeamAvatar people={[member]} />
                    ) : (
                      <AtSign size={16} aria-hidden="true" />
                    )}
                    <span>{choice.name}</span>
                    {sameName && member?.position && <span>{member.position}</span>}
                  </Mention.Item>
                );
              })}
            </Mention.Content>
          </Mention.Portal>
        </Mention.Root>
        <button
          className="team-send"
          type="submit"
          aria-label={t('chat.send')}
          title={delivery}
          disabled={!canSend}
        >
          <ScrapbookIcon name="send-message" fallback={ArrowUp} aria-hidden="true" />
        </button>
      </div>
      <small
        id="team-group-delivery"
        role={problem ? 'alert' : undefined}
        aria-live={problem ? undefined : 'polite'}
      >
        {problem ?? delivery}
      </small>
    </form>
  );
}
