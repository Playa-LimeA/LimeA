import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editGroupDraftText,
  emptyTeamGroupDraft,
  groupDraftAudience,
  replaceGroupDraftText,
  type TeamGroupDraft,
  type TeamGroupReplyDefaults,
} from './team-group-draft.ts';

const mentionsOnly = { replyMode: { kind: 'mentions' }, replyModeRevision: 1 } as const;
const everyoneReplies = { replyMode: { kind: 'everyone' }, replyModeRevision: 2 } as const;

test('orders confirmed mentions by position and distinguishes same-name members after deletion', () => {
  const first = replaceGroupDraftText(
    emptyTeamGroupDraft,
    0,
    0,
    '@林 ',
    { kind: 'member', id: 'second' },
    2,
  );
  const both = replaceGroupDraftText(first, 0, 0, '@林 ', { kind: 'member', id: 'first' }, 2);
  assert.deepEqual(groupDraftAudience(both, [], mentionsOnly), {
    kind: 'members',
    memberIds: ['first', 'second'],
  });
  assert.deepEqual(groupDraftAudience(editGroupDraftText(both, '@林 ', 0), [], mentionsOnly), {
    kind: 'members',
    memberIds: ['second'],
  });
});

test('removing the everyone mention restores explicit targets and pasted text adds none', () => {
  const named = replaceGroupDraftText(
    emptyTeamGroupDraft,
    0,
    0,
    '@林 ',
    { kind: 'member', id: 'one' },
    2,
  );
  const everyone = replaceGroupDraftText(named, 3, 3, '@所有人 ', { kind: 'everyone' }, 4);
  assert.deepEqual(groupDraftAudience(everyone, ['two', 'one'], mentionsOnly), {
    kind: 'everyone',
    expectedMemberIds: ['two', 'one'],
  });
  assert.deepEqual(
    groupDraftAudience(
      replaceGroupDraftText(everyone, 3, 8, '@所有人 '),
      ['two', 'one'],
      mentionsOnly,
    ),
    { kind: 'members', memberIds: ['one'] },
  );
});

test('removing a quote recipient retains the quote and makes the post silent', () => {
  const quoted: TeamGroupDraft = {
    ...emptyTeamGroupDraft,
    text: '了解',
    quote: { id: 'message', text: '已核对', member: { id: 'one', name: '林' } },
    quoteDelivery: 'member',
  };
  const eligible = ['one', 'two'];
  assert.deepEqual(groupDraftAudience(quoted, eligible, everyoneReplies), {
    kind: 'members',
    memberIds: ['one'],
  });
  const silent = { ...quoted, quoteDelivery: 'silent' } as const;
  assert.deepEqual(groupDraftAudience(silent, eligible, everyoneReplies), { kind: 'none' });
  assert.equal(silent.quote?.id, 'message');
  for (const draft of [quoted, silent]) {
    const mentioned = replaceGroupDraftText(draft, 0, 0, '@王 ', { kind: 'member', id: 'two' }, 2);
    assert.deepEqual(groupDraftAudience(mentioned, eligible, everyoneReplies), {
      kind: 'members',
      memberIds: ['two'],
    });
  }
});

test('ordinary drafts submit the mode revision and its expected audience', () => {
  const draft = { ...emptyTeamGroupDraft, text: '早上好 @所有人' };
  const eligible = ['two', 'one', 'three', 'four'];
  const cases: [TeamGroupReplyDefaults, string[]][] = [
    [mentionsOnly, []],
    [everyoneReplies, eligible],
    [{ replyMode: { kind: 'member', memberId: 'one' }, replyModeRevision: 3 }, ['one']],
    [{ replyMode: { kind: 'member', memberId: 'removed' }, replyModeRevision: 4 }, ['two']],
    [{ replyMode: { kind: 'auto', fallbackMemberId: 'one' }, replyModeRevision: 5 }, eligible],
  ];
  for (const [defaults, expectedMemberIds] of cases) {
    assert.deepEqual(groupDraftAudience(draft, eligible, defaults), {
      kind: 'default',
      expectedRevision: defaults.replyModeRevision,
      expectedMemberIds,
    });
  }
  assert.deepEqual(groupDraftAudience(draft, [], everyoneReplies), {
    kind: 'default',
    expectedRevision: 2,
    expectedMemberIds: [],
  });
});
