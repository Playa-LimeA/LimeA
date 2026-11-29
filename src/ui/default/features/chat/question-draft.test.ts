import assert from 'node:assert/strict';
import test from 'node:test';
import type { AskQuestionView } from '../../../../shared/contracts/tools/ask.ts';
import { complete, draftAnswer, empty, skipQuestion, type Draft } from './question-draft.ts';

const q = (id: string, type: 'single' | 'multi' | 'text' = 'single') =>
  ({ id, type, question: id, options: [] }) as unknown as AskQuestionView;

test('只有一题时暂不回答直接提交，答案标记为跳过', () => {
  const questions = [q('a')];
  const result = skipQuestion(questions, new Map(), 0);
  assert.deepEqual(result.outcome, { kind: 'submit' });
  assert.equal(result.drafts.get('a')?.skipped, true);
  assert.deepEqual(draftAnswer(questions[0]!, result.drafts.get('a')!), { id: 'a', selected: [] });
});

test('最后一题暂不回答且其余已完成时提交', () => {
  const questions = [q('a'), q('b', 'text')];
  const drafts = new Map<string, Draft>([['a', { ...empty(), selected: ['x'] }]]);
  const result = skipQuestion(questions, drafts, 1);
  assert.deepEqual(result.outcome, { kind: 'submit' });
  assert.ok(questions.every((item) => complete(result.drafts.get(item.id) ?? empty(), item.type)));
});

test('最后一题暂不回答但前面仍有未完成题时跳到该题', () => {
  const questions = [q('a'), q('b'), q('c')];
  const drafts = new Map<string, Draft>([['b', { ...empty(), selected: ['x'] }]]);
  const result = skipQuestion(questions, drafts, 2);
  assert.deepEqual(result.outcome, { kind: 'goto', index: 0 });
});

test('非最后一题暂不回答只标记并前进，不修改原草稿', () => {
  const questions = [q('a'), q('b')];
  const drafts = new Map<string, Draft>();
  const result = skipQuestion(questions, drafts, 0);
  assert.deepEqual(result.outcome, { kind: 'next', index: 1 });
  assert.equal(result.drafts.get('a')?.skipped, true);
  assert.equal(drafts.size, 0);
});
