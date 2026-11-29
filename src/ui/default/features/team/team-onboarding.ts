import type { ChatMessage } from '../../../../shared/contracts/chat.ts';
import { isTeamOnboardingInput } from '../../../../shared/contracts/team-notice.ts';
import { askQuestionViews, type AskInput } from '../../../../shared/contracts/tools/ask.ts';
import { draftAnswer, empty } from '../chat/question-draft.ts';

export function onboardingView(messages: ChatMessage[], running: boolean) {
  const last = messages.at(-1);
  const onboarding =
    !!last &&
    messages.some(
      (m) => m.runId === last.runId && m.role === 'user' && isTeamOnboardingInput(m.messageId),
    );
  const question =
    onboarding && running
      ? last?.parts.find(
          (p) =>
            p.tool?.name === 'Ask' &&
            p.tool.status === 'running' &&
            p.tool.questionPending &&
            !p.tool.savedAskResult,
        )?.tool
      : undefined;
  const visible = messages.some(
    (m) =>
      m.role === 'assistant' &&
      (m.content.trim() ||
        m.parts.some((p) => (p.kind === 'text' && p.text.trim()) || p.tool?.name === 'Ask')),
  );
  return { question, hideWelcome: visible || running, quietFailure: onboarding && !visible };
}

/** Use exactly the card's custom-answer format, including IDs and empty selections. */
export function onboardingCustomAnswers(input: AskInput, text: string) {
  return askQuestionViews(input).map((q) =>
    draftAnswer(q, { ...empty(), other: true, custom: text }),
  );
}
