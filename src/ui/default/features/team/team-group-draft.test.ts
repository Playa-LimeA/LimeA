import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editGroupDraftText,
  emptyTeamGroupDraft,
  groupDraftAudience,
  replaceGroupDraftText,
} from './team-group-draft.ts';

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
  assert.deepEqual(groupDraftAudience(both, []), {
    kind: 'members',
    memberIds: ['first', 'second'],
  });
  assert.deepEqual(groupDraftAudience(editGroupDraftText(both, '@林 ', 0), []), {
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
  assert.deepEqual(groupDraftAudience(everyone, ['two', 'one']), {
    kind: 'everyone',
    expectedMemberIds: ['two', 'one'],
  });
  assert.deepEqual(
    groupDraftAudience(replaceGroupDraftText(everyone, 3, 8, '@所有人 '), ['two', 'one']),
    { kind: 'members', memberIds: ['one'] },
  );
});

test('removing a quote recipient retains the quote and makes the post silent', () => {
  const quoted = {
    ...emptyTeamGroupDraft,
    text: '了解',
    quote: { id: 'message', text: '已核对', member: { id: 'one', name: '林' } },
    notifyQuotedMember: true,
  };
  assert.deepEqual(groupDraftAudience(quoted, ['one']), { kind: 'members', memberIds: ['one'] });
  const silent = { ...quoted, notifyQuotedMember: false };
  assert.deepEqual(groupDraftAudience(silent, ['one']), { kind: 'none' });
  assert.equal(silent.quote.id, 'message');
});
