import assert from 'node:assert/strict';
import test from 'node:test';
import type { AskInput, AskQuestionView } from '../../../../shared/contracts/tools/ask.ts';
import { complete, draftAnswer, empty, skipQuestion, type Draft } from './question-draft.ts';
import { onboardingView } from '../team/team-onboarding.ts';
import type { ChatMessage } from '../../../../shared/contracts/chat.ts';
import type { ChatToolView } from '../../../../shared/contracts/tools/tool.ts';

function onboardingMessages(
  content = '',
  tool?: ChatToolView,
  inputId = 'team-onboarding:a',
): ChatMessage[] {
  return [
    { messageId: inputId, role: 'user', content: '{"type":"team-onboarding"}', parts: [] },
    {
      messageId: 'assistant',
      role: 'assistant',
      content,
      parts: tool ? [{ kind: 'tool', tool }] : [],
    },
  ].map((message, sequence) => ({
    sessionId: 'team-dm-a',
    runId: 'run',
    sequence,
    status: 'partial',
    revision: 1,
    preview: '',
    contentLength: message.content.length,
    createdAt: 1,
    updatedAt: 1,
    ...message,
  })) as ChatMessage[];
}

test('入驻展示：无模型或空失败保留欢迎语，生成中及真实正文出现后不重复欢迎', () => {
  assert.equal(onboardingView([], false).hideWelcome, false);
  assert.equal(onboardingView(onboardingMessages(), true).hideWelcome, true);
  const failed = onboardingView(onboardingMessages(), false);
  assert.equal(failed.hideWelcome, false);
  assert.equal(failed.quietFailure, true);
  const text = onboardingView(onboardingMessages('你好。'), false);
  assert.equal(text.hideWelcome, true);
  assert.equal(text.quietFailure, false);
});

const helpQuestion: AskInput['questions'][number] = {
  id: 'help',
  question: '先做什么？',
  type: 'single',
  options: [{ label: '学习' }, { label: '开发' }, { label: '规划' }],
};
const onboardingAsk = {
  executionId: 'ask',
  name: 'Ask',
  status: 'running',
  questionPending: true,
  input: { questions: [helpQuestion] },
} as ChatToolView;

test('入驻输入框：仅识别当前待答入驻卡，普通 Ask 和 work-question 不改行为', () => {
  const tool = onboardingAsk;
  const view = onboardingView(onboardingMessages('', tool), true);
  assert.equal(view.waitingForAnswer, true);
  assert.equal(view.directAnswer?.questionId, tool.executionId);
  assert.equal(view.hideWelcome, true);
  assert.equal(onboardingView(onboardingMessages('', tool), false).waitingForAnswer, false);
  assert.equal(
    onboardingView(onboardingMessages('', tool, 'team-work:question:1'), true).waitingForAnswer,
    false,
  );
  assert.equal(
    onboardingView(onboardingMessages('', tool, 'user-message'), true).waitingForAnswer,
    false,
  );
  assert.equal(
    onboardingView(
      onboardingMessages('', {
        ...tool,
        savedAskResult: {
          type: 'ask-answer',
          source: 'user',
          answers: [],
        },
      }),
      true,
    ).waitingForAnswer,
    false,
  );
});

test('入驻输入框文字复用卡片其他答案，保留原题标识和自填文字', () => {
  const { directAnswer } = onboardingView(onboardingMessages('', onboardingAsk), true);
  assert.ok(directAnswer);
  assert.deepEqual(
    draftAnswer(directAnswer.question, { ...empty(), other: true, custom: '先帮我整理需求' }),
    { id: 'help', selected: [], custom: '先帮我整理需求' },
  );
});

test('多题入驻询问保留卡片作答，输入框不代答整批', () => {
  const tool: ChatToolView = {
    ...onboardingAsk,
    input: {
      questions: [
        helpQuestion,
        { id: 'name', question: '如何称呼你？', type: 'text', options: [] },
      ],
    },
  };
  const view = onboardingView(onboardingMessages('', tool), true);
  assert.equal(view.waitingForAnswer, true);
  assert.equal(view.directAnswer, undefined);
});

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
