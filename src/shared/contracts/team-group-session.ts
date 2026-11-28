export const teamGroupSessionPrefix = 'team-group:';

export function isTeamGroupSessionId(sessionId: string): boolean {
  return sessionId.startsWith(teamGroupSessionPrefix);
}
