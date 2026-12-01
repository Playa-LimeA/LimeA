import assert from 'node:assert/strict';
import test from 'node:test';
import { editGroupDraftText, emptyTeamGroupDraft } from './team-group-draft.ts';
import { abandonGroupSend, prepareGroupSend, type TeamGroupSend } from './team-group-send.ts';

const audience = { kind: 'none' } as const;
const draft = {
  ...emptyTeamGroupDraft,
  text: '原文',
  quote: { id: 'quoted-message', text: '引用内容' },
};

test('abandoning unlocks the retained draft and the next submission has a new request key', () => {
  const original = structuredClone(draft);
  const first = prepareGroupSend(new Map(), 'room:a', draft, audience)!;
  const sends = new Map([['room:a', first]]);
  assert.equal(prepareGroupSend(sends, 'room:a', draft, audience), null);
  const abandoned = abandonGroupSend(sends, 'room:a', false, 'send-unconfirmed');
  assert.equal(abandoned.has('room:a'), false);
  assert.deepEqual(draft, original);
  const unchanged = prepareGroupSend(abandoned, 'room:a', draft, audience)!;
  assert.notEqual(unchanged.input.requestKey, first.input.requestKey);
  assert.equal(unchanged.input.text, '原文');
  assert.equal(unchanged.input.replyToId, draft.quote.id);
  const edited = editGroupDraftText(draft, '修改后');
  const next = prepareGroupSend(abandoned, 'room:a', edited, audience)!;
  assert.notEqual(next.input.requestKey, first.input.requestKey);
  assert.equal(next.input.text, '修改后');
  assert.equal(next.input.replyToId, draft.quote.id);
  assert.equal(next.revision, edited.revision);
});

test('abandoning one room leaves other pending and unconfirmed sends intact', () => {
  const sends = new Map<string, TeamGroupSend>();
  for (const id of ['room:a', 'room:pending', 'room:unconfirmed'])
    sends.set(id, prepareGroupSend(sends, id, draft, audience)!);
  const next = abandonGroupSend(sends, 'room:a', false, 'send-unconfirmed');
  assert.equal(next.size, 2);
  for (const id of ['room:pending', 'room:unconfirmed']) {
    assert.equal(next.get(id), sends.get(id));
    assert.equal(prepareGroupSend(next, id, draft, audience), null);
  }
  assert.equal(sends.size, 3);
});

test('in-flight verification, confirmed errors and missing sends cannot be abandoned', () => {
  const submitted = prepareGroupSend(new Map(), 'room:a', draft, audience)!;
  const sends = new Map([['room:a', submitted]]);
  assert.equal(abandonGroupSend(sends, 'room:a', true, 'send-unconfirmed'), sends);
  assert.equal(abandonGroupSend(sends, 'room:a', false, 'team-group-busy'), sends);
  assert.equal(abandonGroupSend(sends, 'room:a', false, null), sends);
  assert.equal(abandonGroupSend(sends, 'room:other', false, 'send-unconfirmed'), sends);
  assert.equal(sends.get('room:a'), submitted);
});

test('plainText option forces none audience and omits replyToId even when quote exists', () => {
  const prepared = prepareGroupSend(
    new Map(),
    'room:a',
    draft,
    { kind: 'members', memberIds: ['member-1'] },
    { plainText: true },
  )!;
  assert.deepEqual(prepared.input.audience, { kind: 'none' });
  assert.equal(prepared.input.replyToId, undefined);
  assert.equal(prepared.input.text, '原文');
});
