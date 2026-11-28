import assert from 'node:assert/strict';
import test from 'node:test';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library.ts';
import {
  canOpenReminderOwner,
  createReminderNavigation,
  dismissReminder,
  emptyReminderCards,
  receiveReminder,
  type ReminderOpenResult,
} from './team-desktop-reminder-state.ts';

function reminder(sessionId: string, messageId: string) {
  return {
    sessionId,
    messageId,
    characterId: 'member',
    characterName: 'Mina',
    preview: 'The report is due.',
  };
}

test('a newer click wins when lookups finish out of order, and reloading leaves a pending click unacknowledged', async () => {
  const lookups = new Map<string, (result: ReminderOpenResult) => void>();
  const acknowledged: string[] = [];
  const navigated: string[] = [];
  const navigation = createReminderNavigation({
    resolve: ({ sessionId }) => new Promise((resolve) => lookups.set(sessionId, resolve)),
    display: ({ sessionId }, result) => navigated.push(`${sessionId}:${result}`),
    acknowledge: (id) => acknowledged.push(id),
  });
  navigation.open(reminder('one', 'a'), 'first');
  navigation.open(reminder('two', 'b'), 'second');
  lookups.get('two')!('available');
  lookups.get('one')!('available');
  await Promise.resolve();
  assert.deepEqual(navigated, ['two:available']);
  assert.deepEqual(acknowledged, ['first', 'second']);
  navigation.open(reminder('three', 'c'), 'third');
  navigation.dispose();
  lookups.get('three')!('available');
  await Promise.resolve();
  assert.deepEqual(navigated, ['two:available']);
  assert.deepEqual(acknowledged, ['first', 'second']);
});

test('an expiring native click reports a transient failure and ignores a late valid result', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  let resolveLookup!: (value: ReminderOpenResult) => void;
  const results: ReminderOpenResult[] = [];
  const acknowledgements: string[] = [];
  const navigation = createReminderNavigation({
    resolve: () =>
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
    display: (_reminder, result) => results.push(result),
    acknowledge: (id) => acknowledgements.push(id),
  });
  navigation.open(reminder('one', 'a'), 'first', 1100);
  t.mock.timers.tick(101);
  resolveLookup('available');
  await Promise.resolve();
  assert.deepEqual(results, ['loadFailed']);
  assert.deepEqual(acknowledgements, ['first']);
});

test('new replies merge by private conversation, and a stale close cannot dismiss a replacement', () => {
  const first = receiveReminder(emptyReminderCards, reminder('one', 'a'), false);
  const second = receiveReminder(first, reminder('one', 'b'), false);
  assert.deepEqual(second.current, { count: 2, reminder: reminder('one', 'b') });
  assert.equal(dismissReminder(second, 'a'), second);
  assert.deepEqual(receiveReminder(second, reminder('two', 'c'), false).current, {
    count: 1,
    reminder: reminder('two', 'c'),
  });
});

test('hovered or keyboard-focused cards stay put until dismissed, while only the latest pending group is kept', () => {
  const first = receiveReminder(emptyReminderCards, reminder('one', 'a'), false);
  const second = receiveReminder(first, reminder('two', 'b'), true);
  const third = receiveReminder(second, reminder('two', 'c'), true);
  assert.equal(third.current, first.current);
  assert.deepEqual(dismissReminder(third, 'a'), {
    current: { count: 2, reminder: reminder('two', 'c') },
    pending: null,
  });
  const fourth = receiveReminder(third, reminder('three', 'd'), true);
  assert.deepEqual(fourth.pending, { count: 1, reminder: reminder('three', 'd') });
});

test('reminder navigation validates current membership, assistant identity, and the original conversation', () => {
  const chats = [
    { characterId: 'member', sessionId: 'old' },
    { characterId: BLANK_CHARACTER_ID, sessionId: 'blank' },
  ];
  const cards = [{ characterId: 'member' }, { characterId: 'replacement' }];
  const company = { memberIds: ['member', 'replacement'], assistantMemberId: 'replacement' };
  assert.equal(canOpenReminderOwner('member', 'old', company, chats, cards), true);
  assert.equal(canOpenReminderOwner('member', 'other', company, chats, cards), false);
  assert.equal(
    canOpenReminderOwner('member', 'old', { ...company, memberIds: ['replacement'] }, chats, cards),
    false,
  );
  assert.equal(canOpenReminderOwner(BLANK_CHARACTER_ID, 'blank', company, chats, cards), false);
  assert.equal(canOpenReminderOwner(BLANK_CHARACTER_ID, 'blank', null, chats, cards), true);
  assert.equal(canOpenReminderOwner('member', 'old', null, chats, cards), false);
});
