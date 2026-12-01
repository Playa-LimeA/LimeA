import type { ChatMessage } from '../../../../shared/contracts/chat.ts';
import { isTeamOnboardingInput } from '../../../../shared/contracts/team-notice.ts';
import { askInputSchema, askQuestionViews } from '../../../../shared/contracts/tools/ask.ts';

export function onboardingView(messages: ChatMessage[], running: boolean) {
  const last = messages.at(-1);
  const onboarding =
    !!last &&
    messages.some(
      (m) => m.runId === last.runId && m.role === 'user' && isTeamOnboardingInput(m.messageId),
    );
  const pendingAsk =
    onboarding && running
      ? last?.parts.find(
          (p) =>
            p.tool?.name === 'Ask' &&
            p.tool.status === 'running' &&
            p.tool.questionPending &&
            !p.tool.savedAskResult,
        )?.tool
      : undefined;
  const input = pendingAsk ? askInputSchema.safeParse(pendingAsk.input) : undefined;
  const question =
    input?.success && input.data.questions.length === 1
      ? askQuestionViews(input.data)[0]
      : undefined;
  const visible = messages.some(
    (m) =>
      m.role === 'assistant' &&
      (m.content.trim() ||
        m.parts.some((p) => (p.kind === 'text' && p.text.trim()) || p.tool?.name === 'Ask')),
  );
  return {
    waitingForAnswer: !!pendingAsk,
    directAnswer:
      pendingAsk && question ? { questionId: pendingAsk.executionId, question } : undefined,
    hideWelcome: visible || running,
    quietFailure: onboarding && !visible,
  };
}
