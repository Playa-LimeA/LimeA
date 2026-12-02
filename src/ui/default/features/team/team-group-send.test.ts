import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editGroupDraftText,
  emptyTeamGroupDraft,
  retainGroupGuidanceTarget,
} from './team-group-draft.ts';
import {
  abandonGroupSend,
  isGroupSendUnconfirmed,
  markGroupSendUnconfirmed,
  prepareGroupSend,
  settleGroupSend,
  type TeamGroupSend,
} from './team-group-send.ts';

const audience = { kind: 'none' } as const;
const draft = {
  ...emptyTeamGroupDraft,
  text: '原文',
  quote: { id: 'quoted-message', text: '引用内容' },
};

test('abandoning unlocks the retained draft and the next submission has a new request key', () => {
  const original = structuredClone(draft);
  const first = prepareGroupSend(new Map(), 'room:a', draft, audience)!;
  const sends = new Map([
    ['room:a', markGroupSendUnconfirmed(new Map([['room:a', first]]), 'room:a').get('room:a')!],
  ]);
  assert.equal(prepareGroupSend(sends, 'room:a', draft, audience), null);
  const abandoned = abandonGroupSend(sends, 'room:a', false);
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
  sends.set('room:a', { ...sends.get('room:a')!, status: 'unconfirmed' });
  const next = abandonGroupSend(sends, 'room:a', false);
  assert.equal(next.size, 2);
  for (const id of ['room:pending', 'room:unconfirmed']) {
    assert.equal(next.get(id), sends.get(id));
    assert.equal(prepareGroupSend(next, id, draft, audience), null);
  }
  assert.equal(sends.size, 3);
});

test('in-flight sends, definite sends and missing sends cannot be abandoned', () => {
  const submitted = prepareGroupSend(new Map(), 'room:a', draft, audience)!;
  const sending = new Map([['room:a', submitted]]);
  assert.equal(abandonGroupSend(sending, 'room:a', false), sending);
  const sends = markGroupSendUnconfirmed(sending, 'room:a');
  assert.equal(abandonGroupSend(sends, 'room:a', true), sends);
  assert.equal(abandonGroupSend(sends, 'room:other', false), sends);
  assert.equal(abandonGroupSend(new Map(), 'room:a', false).size, 0);
});

test('an unconfirmed send keeps its verify and abandon exit through unrelated group actions', () => {
  const submitted = prepareGroupSend(new Map(), 'room:a', draft, audience)!;
  const sends = markGroupSendUnconfirmed(new Map([['room:a', submitted]]), 'room:a');
  assert.equal(isGroupSendUnconfirmed(sends, 'room:a'), true);
  // Other groups settling, and repeated unconfirmed marks, leave the record untouched.
  assert.equal(settleGroupSend(sends, 'room:other'), sends);
  assert.equal(markGroupSendUnconfirmed(sends, 'room:a'), sends);
  assert.equal(isGroupSendUnconfirmed(sends, 'room:a'), true);
  assert.equal(prepareGroupSend(sends, 'room:a', draft, audience), null);
  const abandoned = abandonGroupSend(sends, 'room:a', false);
  assert.equal(isGroupSendUnconfirmed(abandoned, 'room:a'), false);
  assert.ok(prepareGroupSend(abandoned, 'room:a', draft, audience));
});

test('guidance target forces none audience and omits replyToId even when quote exists', () => {
  const prepared = prepareGroupSend(
    new Map(),
    'room:a',
    draft,
    { kind: 'members', memberIds: ['member-1'] },
    { guidanceTarget: { batchId: 'batch-a', generation: 1 } },
  )!;
  assert.deepEqual(prepared.input.audience, { kind: 'none' });
  assert.equal(prepared.input.replyToId, undefined);
  assert.equal(prepared.input.text, '原文');
});

test('引导草稿在批次消失或变化后仍提交原目标，不改用默认全员', () => {
  const target = { batchId: 'batch-a', generation: 1 };
  const bound = retainGroupGuidanceTarget(draft, target);
  for (const current of [null, { batchId: 'batch-b', generation: 2 }]) {
    const retained = retainGroupGuidanceTarget(editGroupDraftText(bound, '继续编辑'), current);
    const prepared = prepareGroupSend(
      new Map(),
      'room:a',
      retained,
      { kind: 'default', expectedRevision: 0, expectedMemberIds: ['a', 'b'] },
      current ? { guidanceTarget: current } : undefined,
    )!;
    assert.deepEqual(prepared.input.guidanceTarget, target);
    assert.deepEqual(prepared.input.audience, { kind: 'none' });
    assert.equal(prepared.input.replyToId, undefined);
  }
  const cleared = retainGroupGuidanceTarget(editGroupDraftText(bound, ''), null);
  assert.equal(cleared.guidanceTarget, undefined);
  assert.deepEqual(
    retainGroupGuidanceTarget(editGroupDraftText(cleared, '新草稿'), null).guidanceTarget,
    undefined,
  );
});

test('abandoning one room while another room has a queued receipt keeps both updates', () => {
  // Room A is unconfirmed; room B's receipt has been queued but not rendered yet.
  const a = prepareGroupSend(new Map(), 'room:a', draft, audience)!;
  const b = prepareGroupSend(new Map(), 'room:b', draft, audience)!;
  const rendered: ReadonlyMap<string, TeamGroupSend> = new Map([
    ['room:a', { ...a, status: 'unconfirmed' }],
    ['room:b', b],
  ]);
  const queue = [
    (previous: typeof rendered) => settleGroupSend(previous, 'room:b'),
    (previous: typeof rendered) => abandonGroupSend(previous, 'room:a', false),
  ];
  const next = queue.reduce((state, update) => update(state), rendered);
  assert.equal(next.size, 0, 'neither A nor B may keep a stale record');
  assert.ok(prepareGroupSend(next, 'room:b', draft, audience), 'room B can send again');
  // A snapshot computed from the rendered state would resurrect B's settled send.
  const stale = abandonGroupSend(rendered, 'room:a', false);
  assert.equal(stale.get('room:b')?.status, 'sending');
});
