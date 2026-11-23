// Model-triggered Team inputs have a host-owned identity separate from user messages.
const noticePrefix = 'team-letter:';
export const teamNoticeInputId = (executionId: string) => noticePrefix + executionId;
export const isTeamNoticeInput = (inputId: string) => inputId.startsWith(noticePrefix);
export const isTeamNoticeRun = (requestKey: string) =>
  requestKey.startsWith('session-input:' + noticePrefix);
