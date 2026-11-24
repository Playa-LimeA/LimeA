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
