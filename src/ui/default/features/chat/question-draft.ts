import type { AskAnswer, AskQuestionView } from '../../../../shared/contracts/tools/ask';

export type Draft = {
  selected: string[];
  /** 「其他」的自填答案；text 题直接作为回答。 */
  custom: string;
  /** 对所选选项或自填答案的补充说明。 */
  note: string;
  other: boolean;
  skipped: boolean;
};
export const empty = (): Draft => ({
  selected: [],
  custom: '',
  note: '',
  other: false,
  skipped: false,
});
export const complete = (draft: Draft, type: AskQuestionView['type']) => {
  if (draft.skipped) return true;
  if (type === 'text') return draft.custom.trim().length > 0;
  return draft.other ? draft.custom.trim().length > 0 : draft.selected.length > 0;
};

export type SkipOutcome =
  { kind: 'next'; index: number } | { kind: 'goto'; index: number } | { kind: 'submit' };

/** 暂不回答当前题：非最后一题前进；最后一题全部完成则提交，否则跳到未完成题。 */
export function skipQuestion(
  questions: readonly Pick<AskQuestionView, 'id' | 'type'>[],
  drafts: ReadonlyMap<string, Draft>,
  index: number,
): { drafts: Map<string, Draft>; outcome: SkipOutcome } {
  const next = new Map(drafts).set(questions[index]!.id, { ...empty(), skipped: true });
  if (index < questions.length - 1)
    return { drafts: next, outcome: { kind: 'next', index: index + 1 } };
  const pending = questions.findIndex((q) => !complete(next.get(q.id) ?? empty(), q.type));
  return {
    drafts: next,
    outcome: pending === -1 ? { kind: 'submit' } : { kind: 'goto', index: pending },
  };
}

export function draftAnswer(question: AskQuestionView, value: Draft, isQuiz = false): AskAnswer {
  const answer: AskAnswer = {
    id: question.id,
    selected: question.type === 'text' ? [] : value.selected,
  };
  if (value.custom.trim() && (question.type === 'text' || value.other))
    answer.custom = value.custom;
  if (value.note.trim() && (isQuiz || (!value.other && value.selected.length > 0)))
    answer.note = value.note;
  return answer;
}
