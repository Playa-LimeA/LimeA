import type { TeamOfficeActivity } from '@limea/plugin-api/browser';

export type { TeamOfficeActivity };

export interface TeamOfficeMember {
  characterId: string;
  name: string;
  avatarUrl: string | null;
  /** 普通工位从零开始计数。已指定的在册助理使用专席。 */
  seatIndex: number | null;
  activity: TeamOfficeActivity;
}

export interface TeamOfficeSnapshot {
  members: TeamOfficeMember[];
  activityState: 'ready' | 'failed';
}
