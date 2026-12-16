import type { MysteryLineRecord } from '../../ports/game-store.ts';
import type {
  ScriptClue,
  ScriptData,
  ScriptFragment,
  ScriptHold,
} from '../../../shared/games/mystery-script/format.ts';
import { conditionMet, type MatchState, type SeatMemory } from './flow.ts';

/**
 * 一个座位能知道的全部信息（设计 6.1、7.4）。提示词和用户视图都只从这里取，
 * 所以别人的角色本、未解锁的片段和看不到的分组发言从结构上进不了请求。
 */

export const RECENT_LINES = 30;
export const RECENT_CHARS = 6000;

/** 发言对这个座位是否可见：公开发言人人可见，组内发言只有当时的组员可见，对局结束后全部公开。 */
export function lineVisible(
  state: MatchState,
  line: Pick<MysteryLineRecord, 'scope' | 'stepId' | 'status'>,
  seat: string,
): boolean {
  if (line.status !== 'shown') return false;
  if (state.finished) return true;
  if (line.scope === 'public') return true;
  const index = Number(line.scope.slice('group:'.length));
  return state.groupsByStep[line.stepId]?.[index]?.includes(seat) === true;
}

export interface SeatKnowledge {
  seat: string;
  role: { id: string; name: string; summary: string };
  fragments: ScriptFragment[];
  /** 当前幕已解锁片段里的行动建议。 */
  advice: string[];
  /** 仍然有效的暴露点。 */
  holds: ScriptHold[];
  clues: { clue: ScriptClue; current: boolean }[];
  memory: SeatMemory | null;
  lines: MysteryLineRecord[];
}

export function fragmentsOf(script: ScriptData, state: MatchState, seat: string): ScriptFragment[] {
  const roleId = state.seats.find((item) => item.id === seat)!.role;
  const role = script.roles.find((item) => item.id === roleId)!;
  return role.book.filter((fragment) => state.unlocked.includes(fragment.id));
}

export function activeHolds(
  script: ScriptData,
  state: MatchState,
  fragments: readonly ScriptFragment[],
): ScriptHold[] {
  return fragments.flatMap((fragment) =>
    (fragment.guide?.hold ?? []).filter(
      (hold) => !hold.until || !conditionMet(script, state, hold.until),
    ),
  );
}

/** lines 只能是服务缓存的本幕发言或分页读出的发言，这里再按可见范围过滤一次。 */
export function knowledgeOf(
  script: ScriptData,
  state: MatchState,
  seat: string,
  lines: readonly MysteryLineRecord[],
  limit = RECENT_LINES,
): SeatKnowledge {
  const roleId = state.seats.find((item) => item.id === seat)!.role;
  const role = script.roles.find((item) => item.id === roleId)!;
  const fragments = fragmentsOf(script, state, seat);
  const currentAct = script.flow[state.act]!.id;
  const advice = fragments
    .filter(
      (fragment) =>
        fragment.guide?.advice && 'act' in fragment.unlock && fragment.unlock.act === currentAct,
    )
    .map((fragment) => fragment.guide!.advice!);
  const visible = lines.filter((line) => lineVisible(state, line, seat));
  const recent: MysteryLineRecord[] = [];
  let chars = 0;
  for (let index = visible.length - 1; index >= 0 && recent.length < limit; index -= 1) {
    chars += visible[index]!.content.length;
    if (chars > RECENT_CHARS * (limit / RECENT_LINES) && recent.length) break;
    recent.unshift(visible[index]!);
  }
  return {
    seat,
    role: { id: role.id, name: role.name, summary: role.summary },
    fragments,
    advice,
    holds: activeHolds(script, state, fragments),
    clues: state.revealed.flatMap((item) => {
      const clue = script.clues.find((entry) => entry.id === item.id);
      return clue ? [{ clue, current: item.act === state.act }] : [];
    }),
    memory: state.memory[seat] ?? null,
    lines: recent,
  };
}
