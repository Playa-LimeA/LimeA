import { isMemoryWriteTool } from './tools/memory.ts';
import { isTeamWorkInput, isTeamWorkQuestion } from './team-work.ts';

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

const schedulePrefix = 'team-schedule:';
const onboardingPrefix = 'team-onboarding:';
export const teamOnboardingInputId = (characterId: string) => onboardingPrefix + characterId;
export const isTeamOnboardingInput = (id: string) => id.startsWith(onboardingPrefix);
export const teamScheduleInputId = (slot: string) => schedulePrefix + slot;
export const isTeamScheduleInput = (id: string) => id.startsWith(schedulePrefix);
export const isTeamHostInput = (id: string) =>
  isTeamScheduleInput(id) ||
  isTeamNoticeInput(id) ||
  isTeamWorkInput(id) ||
  isTeamOnboardingInput(id);
// The public direct-chat API admits only UUID request keys. Host wakeups always use a queue key.
export const isTeamUserRun = (key: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key);

export const isTeamWorkTool = (tool: string) =>
  tool === 'TeamWorkDispatch' || tool === 'TeamWorkStatus' || tool === 'TeamWorkAnswer';

export const isTeamSkillTool = (tool: string) =>
  tool === 'ListSkills' || tool === 'InstallSkill' || tool === 'Skill';

export const isTeamWebTool = (tool: string) => tool === 'WebSearch' || tool === 'WebFetch';

export const teamLocalReadTools = ['Read', 'ReadImage', 'Glob'] as const;
export type TeamLocalReadTool = (typeof teamLocalReadTools)[number];
export const isTeamLocalReadTool = (name: string): name is TeamLocalReadTool =>
  teamLocalReadTools.some((tool) => tool === name);

export const teamCanCallAfterRead = (tool: string) => isTeamLocalReadTool(tool) || tool === 'Ask';

export const teamCanCallPlugin = (key: string, inputId: string, enabled: boolean) =>
  isTeamUserRun(key) && !isTeamHostInput(inputId) && enabled;

export const teamUserCanCall = (key: string, tool: string) =>
  isTeamUserRun(key) &&
  (isMemoryWriteTool(tool) ||
    tool === 'TeamMessage' ||
    tool === 'ListTeamMembers' ||
    isTeamSkillTool(tool) ||
    isTeamWebTool(tool) ||
    isTeamLocalReadTool(tool) ||
    tool === 'Automation' ||
    tool === 'Ask' ||
    tool === 'TeamWorkDispatch' ||
    tool === 'TeamWorkStatus');

export const teamCanCall = (key: string, inputId: string, tool: string) =>
  (teamUserCanCall(key, tool) &&
    ((tool !== 'ListTeamMembers' &&
      !isTeamLocalReadTool(tool) &&
      !isTeamSkillTool(tool) &&
      !isTeamWebTool(tool)) ||
      !isTeamHostInput(inputId))) ||
  (!isTeamUserRun(key) &&
    isTeamWorkQuestion(inputId) &&
    (tool === 'Ask' || tool === 'TeamWorkAnswer')) ||
  (!isTeamUserRun(key) && isTeamOnboardingInput(inputId) && tool === 'Ask');
