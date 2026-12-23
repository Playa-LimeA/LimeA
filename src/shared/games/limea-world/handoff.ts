import type { StaffRole } from './chat-invite.ts';

export interface Letter {
  day: number;
  from: StaffRole | 'owner';
  to: StaffRole | 'owner';
  content: string;
}

/** 仅属于当前存档。from 是老板发起交办的私聊房间，to 是唯一接单人。 */
export interface Handoff {
  id: number;
  from: StaffRole;
  to: StaffRole;
  kind: 'consult' | 'proposal';
  status: 'working' | 'waiting' | 'done' | 'incomplete';
  letters: Letter[];
  proposalId?: number;
}
