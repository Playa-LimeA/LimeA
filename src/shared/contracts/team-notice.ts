// Model-triggered Team inputs have a host-owned identity separate from user messages.
const noticePrefix = 'team-letter:';
export type TeamNoticeKind = 'note' | 'ask' | 'reply';
export const teamNoticeInputId = (executionId: string, kind: TeamNoticeKind = 'note') =>
  noticePrefix + (kind === 'note' ? '' : kind + ':') + executionId;
export function teamNoticeKind(inputId: string): TeamNoticeKind {
  if (inputId.startsWith(noticePrefix + 'ask:')) return 'ask';
  if (inputId.startsWith(noticePrefix + 'reply:')) return 'reply';
  return 'note';
}
export const isTeamNoticeInput = (inputId: string) => inputId.startsWith(noticePrefix);
export const isTeamNoticeRun = (requestKey: string) =>
  requestKey.startsWith('session-input:' + noticePrefix);
