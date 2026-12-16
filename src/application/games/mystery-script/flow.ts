import type { MysteryLineInput, MysteryLineKind } from '../../ports/game-store.ts';
import { createRng, shuffle, type RngState } from '../kernel/rng.ts';
import type {
  ScriptCondition,
  ScriptData,
  ScriptStep,
} from '../../../shared/games/mystery-script/format.ts';

/**
 * 剧本杀流程解释器（纯函数）：环节推进、条件求值、片段解锁、公聊与分组的发言调度、抉择与结局。
 * 每个变更函数返回新状态和这次新增的发言行；发言行由服务随动作同一事务写入。
 * 设计见 docs/games/mystery-script-design.md 第 3、4 节。
 */

export const LINE_MAX_CHARS = 2000;
export const SAY_MAX_CHARS = 300;

export interface SeatState {
  id: string;
  kind: 'user' | 'character';
  characterId?: string;
  /** 资料库角色名或用户昵称。 */
  name: string;
  /** 扮演的剧本人物。 */
  role: string;
  color: string;
}

export interface SeatMemory {
  claims: { act: string; text: string }[];
  suspicions: { role: string; text: string }[];
  pressure: string[];
}

/** 一个讨论范围（公聊或某一组）的发言调度状态。 */
export interface ScopeState {
  scope: string;
  members: string[];
  maxLines: number;
  lines: number;
  /** 用户发言或换人时加一；在途调用带着发出时的轮次号，落地时不符就丢弃。 */
  turn: number;
  lastSpoke: Record<string, number>;
  /** 连续沉默次数。 */
  silent: number;
  /** 被点名、应当下一个回应的座位。 */
  addressee: string | null;
  calling: { seat: string; token: number } | null;
  done: boolean;
  nudgesFired: string[];
  /** 'round' 为轮流发言：按座位顺序每人一次。旧状态没有这个字段，按 'free' 处理。 */
  mode?: 'free' | 'round';
  /** 用户还没看完（点下一位或朗读结束）的角色发言行号；只用于用户所在的范围。 */
  awaiting?: number | null;
  /** 用户还没看完上一句时已经落地的下一句发言，确认后再写入。 */
  held?: { seat: string; say: string; to: string | null } | null;
}

export type StageState =
  | { type: 'read' }
  | { type: 'narrate' }
  | { type: 'discuss'; scope: ScopeState }
  | {
      type: 'groups';
      phase: 'choose' | 'talk' | 'report';
      scopes: ScopeState[];
      /** 每组的汇报人；用户所在组由用户汇报。 */
      reporters: string[];
      reportIndex: number;
      reportCalling: { seat: string; token: number } | null;
    }
  | { type: 'perform'; action: number }
  | { type: 'choice'; calling: Record<string, number>; attempts: Record<string, number> }
  | { type: 'ending' }
  | {
      type: 'memory';
      /** 还没更新完记忆的座位 → 在途调用的令牌（0 表示待发）。 */
      pending: Record<string, number>;
      /** 整理完以后进入的幕。 */
      nextAct: number;
    };

export interface MatchState {
  script: { id: string; digest: string; title: string; acts: number };
  seats: SeatState[];
  userSeat: string;
  rng: RngState;
  act: number;
  step: number;
  stage: StageState;
  /** 已开始读本的幕（片段的 act 条件以此为准）。 */
  readActs: string[];
  ended: string[];
  revealed: { id: string; act: number }[];
  unlocked: string[];
  /** 每个分组环节的分组（座位编号），用于判定组内发言的可见范围。 */
  groupsByStep: Record<string, string[][]>;
  memory: Record<string, SeatMemory>;
  choices: Record<string, { option: string; note: string; auto: boolean }>;
  nextLine: number;
  nextToken: number;
  finished: boolean;
  /** 剧本包不可用时记下原因，对局保持暂停、拒绝继续。 */
  unavailable?: string;
}

export interface Transition {
  state: MatchState;
  lines: MysteryLineInput[];
}

const clone = <T>(value: T): T => structuredClone(value);

export function stepAt(script: ScriptData, state: Pick<MatchState, 'act' | 'step'>): ScriptStep {
  return script.flow[state.act]!.steps[state.step]!;
}

export function roleOfSeat(state: MatchState, seat: string): string {
  return state.seats.find((item) => item.id === seat)!.role;
}

export function seatOfRole(state: MatchState, role: string): string | undefined {
  return state.seats.find((item) => item.role === role)?.id;
}

// ---------- 条件 ----------

export function conditionMet(
  script: ScriptData,
  state: MatchState,
  condition: ScriptCondition,
): boolean {
  if ('all' in condition) return condition.all.every((item) => conditionMet(script, state, item));
  if ('act' in condition) return state.readActs.includes(condition.act);
  if ('after' in condition) return state.ended.includes(condition.after);
  if ('clue' in condition) return state.revealed.some((item) => item.id === condition.clue);
  return Object.entries(condition.choice).every(([role, option]) => {
    const seat = seatOfRole(state, role);
    return seat !== undefined && state.choices[seat]?.option === option;
  });
}

function refreshUnlocked(script: ScriptData, state: MatchState): void {
  for (const role of script.roles)
    for (const fragment of role.book)
      if (!state.unlocked.includes(fragment.id) && conditionMet(script, state, fragment.unlock))
        state.unlocked.push(fragment.id);
}

// ---------- 创建与推进 ----------

export function createMatch(input: {
  script: ScriptData;
  digest: string;
  seats: SeatState[];
  seed: number;
}): Transition {
  const state: MatchState = {
    script: {
      id: input.script.id,
      digest: input.digest,
      title: input.script.title,
      acts: input.script.flow.length,
    },
    seats: input.seats,
    userSeat: input.seats.find((seat) => seat.kind === 'user')!.id,
    rng: createRng(input.seed),
    act: 0,
    step: 0,
    stage: { type: 'read' },
    readActs: [],
    ended: [],
    revealed: [],
    unlocked: [],
    groupsByStep: {},
    memory: Object.fromEntries(
      input.seats
        .filter((seat) => seat.kind === 'character')
        .map((seat) => [seat.id, { claims: [], suspicions: [], pressure: [] }]),
    ),
    choices: {},
    nextLine: 1,
    nextToken: 1,
    finished: false,
  };
  const lines: MysteryLineInput[] = [];
  enterStep(input.script, state, lines);
  return { state, lines };
}

function newScope(
  scope: string,
  members: string[],
  maxLines: number,
  mode: 'free' | 'round' = 'free',
): ScopeState {
  return {
    mode,
    awaiting: null,
    held: null,
    scope,
    members,
    maxLines,
    lines: 0,
    turn: 0,
    lastSpoke: {},
    silent: 0,
    addressee: null,
    calling: null,
    done: false,
    nudgesFired: [],
  };
}

function pushLine(
  state: MatchState,
  lines: MysteryLineInput[],
  input: {
    stepId: string;
    scope: string;
    seatId: string | null;
    kind: MysteryLineKind;
    addressee?: string | null;
    content: string;
  },
): void {
  // 长文本（旁白、朗读）按上限切成多条，保持顺序。
  const text = input.content.trim();
  for (let offset = 0; offset < text.length; offset += LINE_MAX_CHARS) {
    lines.push({
      lineNo: state.nextLine++,
      stepId: input.stepId,
      scope: input.scope,
      seatId: input.seatId,
      kind: input.kind,
      addressee: input.addressee ?? null,
      content: text.slice(offset, offset + LINE_MAX_CHARS),
      status: 'shown',
    });
  }
}

/** 进入当前游标处的环节；不需要等待的环节（发线索）立即完成并继续。 */
function enterStep(script: ScriptData, state: MatchState, lines: MysteryLineInput[]): void {
  for (;;) {
    const act = script.flow[state.act]!;
    const step = stepAt(script, state);
    if (state.step === 0 && !act.steps.some((item) => item.type === 'read'))
      markActRead(script, state, act.id);
    switch (step.type) {
      case 'read':
        markActRead(script, state, act.id);
        state.stage = { type: 'read' };
        return;
      case 'narrate':
        pushLine(state, lines, {
          stepId: step.id,
          scope: 'public',
          seatId: null,
          kind: 'narrate',
          content: script.texts[step.text]!,
        });
        state.stage = { type: 'narrate' };
        return;
      case 'clues':
        for (const id of step.clues)
          if (!state.revealed.some((item) => item.id === id))
            state.revealed.push({ id, act: state.act });
        if (!finishStep(script, state, lines)) return;
        continue;
      case 'discuss': {
        const scope = newScope(
          'public',
          state.seats.map((seat) => seat.id),
          step.maxLines,
        );
        state.stage = { type: 'discuss', scope };
        fireNudges(script, state, scope, step.id, step.nudges, 'start', lines);
        return;
      }
      case 'round': {
        // 按剧本里人物的顺序轮流。
        const members = script.roles.map((role) => seatOfRole(state, role.id)!);
        state.stage = {
          type: 'discuss',
          scope: newScope('public', members, members.length, 'round'),
        };
        return;
      }
      case 'groups': {
        if (Array.isArray(step.groups)) {
          const groups = step.groups.map((roles) => roles.map((role) => seatOfRole(state, role)!));
          startGroups(state, step.id, groups, step.maxLines);
        } else
          state.stage = {
            type: 'groups',
            phase: 'choose',
            scopes: [],
            reporters: [],
            reportIndex: 0,
            reportCalling: null,
          };
        return;
      }
      case 'perform':
        state.stage = { type: 'perform', action: 0 };
        if (!runPerform(script, state, lines)) return;
        continue;
      case 'choice':
        state.stage = { type: 'choice', calling: {}, attempts: {} };
        return;
      case 'ending':
        state.stage = { type: 'ending' };
        return;
    }
  }
}

function markActRead(script: ScriptData, state: MatchState, actId: string): void {
  if (!state.readActs.includes(actId)) state.readActs.push(actId);
  refreshUnlocked(script, state);
}

/** 结束当前环节并移到下一个；跨幕时先整理记忆。返回 true 表示游标已经指向一个待进入的环节。 */
function finishStep(script: ScriptData, state: MatchState, lines: MysteryLineInput[]): boolean {
  const step = stepAt(script, state);
  if (!state.ended.includes(step.id)) state.ended.push(step.id);
  refreshUnlocked(script, state);
  const act = script.flow[state.act]!;
  if (state.step + 1 < act.steps.length) {
    state.step += 1;
    return true;
  }
  if (state.act + 1 >= script.flow.length) {
    state.finished = true;
    return false;
  }
  if (needsMemory(script, state.act + 1)) {
    const pending = Object.fromEntries(
      state.seats.filter((seat) => seat.kind === 'character').map((seat) => [seat.id, 0]),
    );
    state.stage = { type: 'memory', pending, nextAct: state.act + 1 };
    void lines;
    return false;
  }
  state.act += 1;
  state.step = 0;
  return true;
}

/** 之后还有讨论类环节时才值得整理记忆。 */
function needsMemory(script: ScriptData, fromAct: number): boolean {
  return script.flow
    .slice(fromAct)
    .some((act) =>
      act.steps.some(
        (step) =>
          step.type === 'discuss' ||
          step.type === 'round' ||
          step.type === 'groups' ||
          step.type === 'choice',
      ),
    );
}

function advance(script: ScriptData, state: MatchState, lines: MysteryLineInput[]): void {
  if (finishStep(script, state, lines)) enterStep(script, state, lines);
}

// ---------- 用户推进 ----------

export type UserAdvanceError = 'not-now';

/** 用户点“继续 / 读完了 / 结束讨论”。 */
export function userAdvance(
  script: ScriptData,
  previous: MatchState,
): Transition | { error: UserAdvanceError } {
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  const { stage } = state;
  if (state.finished) return { error: 'not-now' };
  switch (stage.type) {
    case 'read':
    case 'narrate':
    case 'ending':
      advance(script, state, lines);
      return { state, lines };
    case 'discuss':
      stage.scope.done = true;
      stage.scope.calling = null;
      advance(script, state, lines);
      return { state, lines };
    case 'groups': {
      if (stage.phase !== 'talk') return { error: 'not-now' };
      const own = stage.scopes.find((scope) => scope.members.includes(state.userSeat))!;
      own.done = true;
      own.calling = null;
      maybeFinishGroupTalk(script, state, lines);
      return { state, lines };
    }
    case 'perform': {
      const step = stepAt(script, state) as Extract<ScriptStep, { type: 'perform' }>;
      const action = step.actions[stage.action];
      if (!action) return { error: 'not-now' };
      stage.action += 1;
      if (runPerform(script, state, lines)) advance(script, state, lines);
      return { state, lines };
    }
    case 'choice':
    case 'memory':
      return { error: 'not-now' };
  }
}

/**
 * 从 stage.action 开始执行戏码：朗读写入发言后停下等用户点继续，展示线索立即执行，停顿交给界面计时。
 * 返回 true 表示戏码全部完成、应当结束本环节。
 */
function runPerform(script: ScriptData, state: MatchState, lines: MysteryLineInput[]): boolean {
  const stage = state.stage as Extract<StageState, { type: 'perform' }>;
  const step = stepAt(script, state) as Extract<ScriptStep, { type: 'perform' }>;
  for (;;) {
    const action = step.actions[stage.action];
    if (!action) return true;
    if ('show' in action) {
      for (const id of action.show)
        if (!state.revealed.some((item) => item.id === id))
          state.revealed.push({ id, act: state.act });
      stage.action += 1;
      continue;
    }
    if ('recite' in action) {
      const seat = seatOfRole(state, action.recite.role)!;
      // 只在走到这个动作时写一次；之后等用户点继续（stage.action 加一）。
      pushLine(state, lines, {
        stepId: step.id,
        scope: 'public',
        seatId: seat,
        kind: 'recite',
        content: script.texts[action.recite.text]!,
      });
    }
    return false;
  }
}

// ---------- 讨论调度 ----------

function characterMembers(state: MatchState, scope: ScopeState): string[] {
  return scope.members.filter(
    (seat) => state.seats.find((item) => item.id === seat)?.kind === 'character',
  );
}

/** 下一个该说话的角色：被点名者优先，否则轮到最久没说话的角色（座位顺序打破平局），不连续说两句。 */
export function nextSpeaker(state: MatchState, scope: ScopeState): string | null {
  // 用户还没看完上一句时最多预取一句：已有暂存的发言就不再发起。
  if (scope.done || scope.calling || scope.held) return null;
  if (scope.mode === 'round') {
    const seat = roundNext(scope);
    return seat && seat !== state.userSeat ? seat : null;
  }
  if (scope.addressee === state.userSeat) return null;
  const candidates = characterMembers(state, scope);
  if (scope.addressee && candidates.includes(scope.addressee)) return scope.addressee;
  const last = Object.entries(scope.lastSpoke).sort((a, b) => b[1] - a[1])[0]?.[0];
  const order = state.seats.map((seat) => seat.id);
  const pool = candidates.length > 1 ? candidates.filter((seat) => seat !== last) : candidates;
  return (
    [...pool].sort(
      (a, b) =>
        (scope.lastSpoke[a] ?? 0) - (scope.lastSpoke[b] ?? 0) ||
        order.indexOf(a) - order.indexOf(b),
    )[0] ?? null
  );
}

/** 轮流发言里下一个还没轮到过的座位（成员按座位顺序排列）。 */
export function roundNext(scope: ScopeState): string | null {
  return scope.members.find((seat) => scope.lastSpoke[seat] === undefined) ?? null;
}

/** 用户所在的范围要等用户看完一句再出下一句；别的组照常进行。 */
function gated(state: MatchState, scope: ScopeState): boolean {
  return scope.members.includes(state.userSeat);
}

function scopeById(state: MatchState, scopeId: string): ScopeState | undefined {
  const { stage } = state;
  if (stage.type === 'discuss') return stage.scope.scope === scopeId ? stage.scope : undefined;
  if (stage.type === 'groups') return stage.scopes.find((scope) => scope.scope === scopeId);
  return undefined;
}

/** 在线的讨论范围（公聊或分组讨论阶段的各组）。 */
export function liveScopes(state: MatchState): ScopeState[] {
  const { stage } = state;
  if (stage.type === 'discuss') return [stage.scope];
  if (stage.type === 'groups' && stage.phase === 'talk') return stage.scopes;
  return [];
}

export function scopeOfSeat(state: MatchState, seat: string): ScopeState | undefined {
  return liveScopes(state).find((scope) => scope.members.includes(seat));
}

export type CharacterWork =
  | { kind: 'say'; seat: string; scope: string; turn: number; token: number }
  | { kind: 'report'; seat: string; group: number; token: number }
  | { kind: 'choice'; seat: string; token: number }
  | { kind: 'memory'; seat: string; token: number };

/** 列出现在该发起的角色调用，并在状态里标记为在途。 */
export function claimWork(previous: MatchState): { state: MatchState; work: CharacterWork[] } {
  if (previous.finished || previous.unavailable) return { state: previous, work: [] };
  const state = clone(previous);
  const work: CharacterWork[] = [];
  const token = () => state.nextToken++;
  for (const scope of liveScopes(state)) {
    const seat = nextSpeaker(state, scope);
    if (!seat) continue;
    scope.calling = { seat, token: token() };
    work.push({
      kind: 'say',
      seat,
      scope: scope.scope,
      turn: scope.turn,
      token: scope.calling.token,
    });
  }
  const { stage } = state;
  if (stage.type === 'groups' && stage.phase === 'report' && !stage.reportCalling) {
    const seat = stage.reporters[stage.reportIndex];
    if (seat && seat !== state.userSeat) {
      stage.reportCalling = { seat, token: token() };
      work.push({
        kind: 'report',
        seat,
        group: stage.reportIndex,
        token: stage.reportCalling.token,
      });
    }
  }
  if (stage.type === 'choice')
    for (const seat of state.seats) {
      if (seat.kind !== 'character' || state.choices[seat.id] || stage.calling[seat.id]) continue;
      stage.calling[seat.id] = token();
      work.push({ kind: 'choice', seat: seat.id, token: stage.calling[seat.id]! });
    }
  if (stage.type === 'memory')
    for (const [seat, current] of Object.entries(stage.pending)) {
      if (current) continue;
      stage.pending[seat] = token();
      work.push({ kind: 'memory', seat, token: stage.pending[seat]! });
    }
  return work.length ? { state, work } : { state: previous, work };
}

/** 当前仍然有效的在途令牌；服务据此中止作废的调用。 */
export function liveTokens(state: MatchState): Set<number> {
  const tokens = new Set<number>();
  for (const scope of liveScopes(state)) if (scope.calling) tokens.add(scope.calling.token);
  const { stage } = state;
  if (stage.type === 'groups' && stage.reportCalling) tokens.add(stage.reportCalling.token);
  if (stage.type === 'choice') for (const value of Object.values(stage.calling)) tokens.add(value);
  if (stage.type === 'memory')
    for (const value of Object.values(stage.pending)) if (value) tokens.add(value);
  return tokens;
}

export interface SpeechResult {
  say: string | null;
  /** 点名的座位。 */
  to: string | null;
}

/** 角色发言落地。令牌不符（被用户插话或换环节作废）时返回 null。 */
export function applySay(
  script: ScriptData,
  previous: MatchState,
  work: Extract<CharacterWork, { kind: 'say' }>,
  result: SpeechResult,
): Transition | null {
  const current = scopeById(previous, work.scope);
  if (!current?.calling || current.calling.token !== work.token) return null;
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  const scope = scopeById(state, work.scope)!;
  scope.calling = null;
  if (result.say && scope.awaiting) {
    scope.held = { seat: work.seat, say: result.say, to: result.to };
    return { state, lines };
  }
  landSay(script, state, scope, work.seat, result, lines);
  return { state, lines };
}

function landSay(
  script: ScriptData,
  state: MatchState,
  scope: ScopeState,
  seat: string,
  result: SpeechResult,
  lines: MysteryLineInput[],
): void {
  const step = stepAt(script, state);
  if (scope.addressee === seat) scope.addressee = null;
  if (result.say) {
    pushLine(state, lines, {
      stepId: step.id,
      scope: scope.scope,
      seatId: seat,
      kind: 'say',
      addressee: result.to,
      content: result.say.slice(0, SAY_MAX_CHARS),
    });
    scope.lines += 1;
    scope.silent = 0;
    scope.lastSpoke[seat] = lines.at(-1)!.lineNo;
    if (gated(state, scope)) scope.awaiting = lines.at(-1)!.lineNo;
    if (result.to && result.to !== seat && scope.members.includes(result.to))
      scope.addressee = result.to;
  } else {
    scope.silent += 1;
    // 沉默的人也算“刚轮到过”，避免反复点到同一个不想说话的人。
    scope.lastSpoke[seat] = state.nextLine - 0.5;
  }
  if (step.type === 'discuss')
    fireNudges(script, state, scope, step.id, step.nudges, 'silence', lines);
  settleScope(script, state, scope, lines);
}

/** 用户看完一句（点下一位或朗读结束）：放出暂存的下一句。lineNo 不是当前等待的那句时不处理。 */
export function userNext(
  script: ScriptData,
  previous: MatchState,
  lineNo: number,
): Transition | null {
  const own = scopeOfSeat(previous, previous.userSeat);
  if (!own?.awaiting || own.awaiting !== lineNo) return null;
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  const scope = scopeOfSeat(state, state.userSeat)!;
  scope.awaiting = null;
  const held = scope.held;
  scope.held = null;
  if (held && !scope.done) landSay(script, state, scope, held.seat, held, lines);
  return { state, lines };
}

function settleScope(
  script: ScriptData,
  state: MatchState,
  scope: ScopeState,
  lines: MysteryLineInput[],
): void {
  const characters = characterMembers(state, scope).length;
  const over =
    scope.mode === 'round'
      ? roundNext(scope) === null
      : scope.lines >= scope.maxLines || (characters > 0 && scope.silent >= characters);
  if (over) {
    scope.done = true;
    scope.calling = null;
  }
  // 用户所在的范围到达上限后等用户点继续；没有用户的组自动结束。
  if (state.stage.type === 'groups') maybeFinishGroupTalk(script, state, lines);
}

function fireNudges(
  script: ScriptData,
  state: MatchState,
  scope: ScopeState,
  stepId: string,
  nudgeIds: readonly string[],
  moment: 'start' | 'silence',
  lines: MysteryLineInput[],
): void {
  for (const id of nudgeIds) {
    const nudge = script.nudges.find((item) => item.id === id);
    if (!nudge || scope.nudgesFired.includes(id)) continue;
    const due =
      'stepStart' in nudge.when
        ? moment === 'start'
        : moment === 'silence' && scope.silent >= nudge.when.silentLines;
    if (!due) continue;
    scope.nudgesFired.push(id);
    const addressee = nudge.address ? (seatOfRole(state, nudge.address) ?? null) : null;
    pushLine(state, lines, {
      stepId,
      scope: scope.scope,
      seatId: null,
      kind: 'nudge',
      addressee,
      content: nudge.text,
    });
    scope.silent = 0;
    scope.addressee = addressee;
    return;
  }
}

/** 用户在当前讨论范围里发言；本范围的在途调用作废。 */
export function userSay(
  script: ScriptData,
  previous: MatchState,
  input: { text: string; to: string | null },
): Transition | null {
  const own = scopeOfSeat(previous, previous.userSeat);
  if (!own || own.done) return null;
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  const scope = scopeOfSeat(state, state.userSeat)!;
  pushLine(state, lines, {
    stepId: stepAt(script, state).id,
    scope: scope.scope,
    seatId: state.userSeat,
    kind: 'say',
    addressee: input.to,
    content: input.text.slice(0, SAY_MAX_CHARS),
  });
  scope.turn += 1;
  scope.calling = null;
  // 用户插话后，暂存的那句是在插话之前想好的，丢掉重新调度。
  scope.held = null;
  scope.awaiting = null;
  scope.lines += 1;
  scope.silent = 0;
  scope.lastSpoke[state.userSeat] = lines.at(-1)!.lineNo;
  scope.addressee =
    input.to && input.to !== state.userSeat && scope.members.includes(input.to) ? input.to : null;
  if (scope.mode === 'round' ? roundNext(scope) === null : scope.lines >= scope.maxLines)
    scope.done = true;
  if (state.stage.type === 'groups') maybeFinishGroupTalk(script, state, lines);
  return { state, lines };
}

/** 被点名时用户选择不接话。 */
export function userPass(previous: MatchState): MatchState | null {
  const own = scopeOfSeat(previous, previous.userSeat);
  if (!own || own.done) return null;
  // 轮流发言轮到用户时可以跳过自己。
  if (own.mode === 'round') {
    if (roundNext(own) !== previous.userSeat) return null;
    const state = clone(previous);
    const scope = scopeOfSeat(state, state.userSeat)!;
    scope.lastSpoke[state.userSeat] = state.nextLine - 0.5;
    if (roundNext(scope) === null) scope.done = true;
    return state;
  }
  if (own.addressee !== previous.userSeat) return null;
  const state = clone(previous);
  scopeOfSeat(state, state.userSeat)!.addressee = null;
  return state;
}

// ---------- 分组 ----------

/** 用户选组后随机分配其余角色；每组至少两人，人数尽量平均。 */
export function chooseGroup(
  script: ScriptData,
  previous: MatchState,
  group: number,
): Transition | null {
  const step = stepAt(script, previous);
  if (
    step.type !== 'groups' ||
    previous.stage.type !== 'groups' ||
    previous.stage.phase !== 'choose'
  )
    return null;
  const count = step.groups as number;
  if (!Number.isInteger(group) || group < 0 || group >= count) return null;
  const state = clone(previous);
  const others = shuffle(
    state.rng,
    state.seats.filter((seat) => seat.id !== state.userSeat).map((seat) => seat.id),
  );
  const total = state.seats.length;
  const sizes = Array.from(
    { length: count },
    (_, index) => Math.floor(total / count) + (index < total % count ? 1 : 0),
  );
  // 用户所在组取一个最大的名额，其余按顺序填。
  const groups: string[][] = sizes.map(() => []);
  groups[group]!.push(state.userSeat);
  let cursor = 0;
  for (const seat of others) {
    while (groups[cursor]!.length >= sizes[cursor]!) cursor += 1;
    groups[cursor]!.push(seat);
  }
  startGroups(state, step.id, groups, step.maxLines);
  return { state, lines: [] };
}

function startGroups(
  state: MatchState,
  stepId: string,
  groups: string[][],
  maxLines: number,
): void {
  state.groupsByStep[stepId] = groups;
  const reporters = groups.map((members) =>
    members.includes(state.userSeat) ? state.userSeat : shuffle(state.rng, members)[0]!,
  );
  state.stage = {
    type: 'groups',
    phase: 'talk',
    scopes: groups.map((members, index) => newScope(`group:${index}`, members, maxLines)),
    reporters,
    reportIndex: 0,
    reportCalling: null,
  };
}

function maybeFinishGroupTalk(
  script: ScriptData,
  state: MatchState,
  lines: MysteryLineInput[],
): void {
  const stage = state.stage;
  if (stage.type !== 'groups' || stage.phase !== 'talk') return;
  if (!stage.scopes.every((scope) => scope.done)) return;
  const step = stepAt(script, state) as Extract<ScriptStep, { type: 'groups' }>;
  if (!step.report) {
    advance(script, state, lines);
    return;
  }
  stage.phase = 'report';
  stage.reportIndex = 0;
}

/** 汇报：用户汇报自己组（可以跳过）；角色汇报由 applyReport 落地。 */
export function userReport(
  script: ScriptData,
  previous: MatchState,
  text: string | null,
): Transition | null {
  const stage = previous.stage;
  if (stage.type !== 'groups' || stage.phase !== 'report') return null;
  if (stage.reporters[stage.reportIndex] !== previous.userSeat) return null;
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  if (text?.trim())
    pushLine(state, lines, {
      stepId: stepAt(script, state).id,
      scope: 'public',
      seatId: state.userSeat,
      kind: 'report',
      content: text.slice(0, SAY_MAX_CHARS),
    });
  nextReport(script, state, lines);
  return { state, lines };
}

export function applyReport(
  script: ScriptData,
  previous: MatchState,
  work: Extract<CharacterWork, { kind: 'report' }>,
  text: string | null,
): Transition | null {
  const stage = previous.stage;
  if (stage.type !== 'groups' || stage.reportCalling?.token !== work.token) return null;
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  if (text)
    pushLine(state, lines, {
      stepId: stepAt(script, state).id,
      scope: 'public',
      seatId: work.seat,
      kind: 'report',
      content: text.slice(0, SAY_MAX_CHARS),
    });
  nextReport(script, state, lines);
  return { state, lines };
}

function nextReport(script: ScriptData, state: MatchState, lines: MysteryLineInput[]): void {
  const stage = state.stage as Extract<StageState, { type: 'groups' }>;
  stage.reportCalling = null;
  stage.reportIndex += 1;
  if (stage.reportIndex >= stage.reporters.length) advance(script, state, lines);
}

// ---------- 抉择与记忆 ----------

export function userChoose(
  script: ScriptData,
  previous: MatchState,
  input: { option: string; note: string },
): Transition | null {
  if (previous.stage.type !== 'choice' || previous.choices[previous.userSeat]) return null;
  const role = roleOfSeat(previous, previous.userSeat);
  const choice = script.choices.find((item) => item.role === role);
  if (!choice?.options.some((item) => item.id === input.option)) return null;
  const state = clone(previous);
  state.choices[state.userSeat] = {
    option: input.option,
    note: input.note.slice(0, choice.noteMaxChars),
    auto: false,
  };
  const lines: MysteryLineInput[] = [];
  maybeFinishChoice(script, state, lines);
  return { state, lines };
}

/** 角色抉择落地；option 为 null 表示这次调用失败。失败第二次才按第一个选项代选。 */
export function applyChoice(
  script: ScriptData,
  previous: MatchState,
  work: Extract<CharacterWork, { kind: 'choice' }>,
  result: { option: string; note: string } | null,
): Transition | null {
  const stage = previous.stage;
  if (stage.type !== 'choice' || stage.calling[work.seat] !== work.token) return null;
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  const current = state.stage as Extract<StageState, { type: 'choice' }>;
  delete current.calling[work.seat];
  const role = roleOfSeat(state, work.seat);
  const choice = script.choices.find((item) => item.role === role)!;
  const valid = result && choice.options.some((item) => item.id === result.option);
  if (valid) {
    state.choices[work.seat] = {
      option: result.option,
      note: result.note.slice(0, choice.noteMaxChars),
      auto: false,
    };
  } else {
    current.attempts[work.seat] = (current.attempts[work.seat] ?? 0) + 1;
    if (current.attempts[work.seat]! >= 2)
      state.choices[work.seat] = { option: choice.options[0]!.id, note: '', auto: true };
  }
  maybeFinishChoice(script, state, lines);
  return { state, lines };
}

function maybeFinishChoice(script: ScriptData, state: MatchState, lines: MysteryLineInput[]): void {
  if (state.seats.every((seat) => state.choices[seat.id])) advance(script, state, lines);
}

const MEMORY_LIMIT = 20;
const MEMORY_TEXT = 80;

export function applyMemory(
  script: ScriptData,
  previous: MatchState,
  work: Extract<CharacterWork, { kind: 'memory' }>,
  memory: SeatMemory | null,
): Transition | null {
  const stage = previous.stage;
  if (stage.type !== 'memory' || stage.pending[work.seat] !== work.token) return null;
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  const current = state.stage as Extract<StageState, { type: 'memory' }>;
  delete current.pending[work.seat];
  if (memory) {
    const old = state.memory[work.seat] ?? { claims: [], suspicions: [], pressure: [] };
    const trim = (text: string) => text.slice(0, MEMORY_TEXT);
    state.memory[work.seat] = {
      claims: [
        ...old.claims,
        ...memory.claims.map((item) => ({ ...item, text: trim(item.text) })),
      ].slice(-MEMORY_LIMIT),
      suspicions: [
        ...old.suspicions,
        ...memory.suspicions.map((item) => ({ ...item, text: trim(item.text) })),
      ].slice(-MEMORY_LIMIT),
      pressure: [...old.pressure, ...memory.pressure.map(trim)].slice(-MEMORY_LIMIT),
    };
  }
  if (Object.keys(current.pending).length === 0) {
    state.act = current.nextAct;
    state.step = 0;
    enterStep(script, state, lines);
  }
  return { state, lines };
}

// ---------- 暂停与恢复 ----------

/** 暂停：清掉在途标记，继续时重新发起。 */
export function pause(previous: MatchState): MatchState {
  const state = clone(previous);
  for (const scope of liveScopes(state)) scope.calling = null;
  const { stage } = state;
  if (stage.type === 'groups') stage.reportCalling = null;
  if (stage.type === 'choice') stage.calling = {};
  if (stage.type === 'memory')
    for (const seat of Object.keys(stage.pending)) stage.pending[seat] = 0;
  return state;
}

/**
 * 崩溃后恢复：结果不明的调用不重发。发言和汇报按沉默处理；记忆更新保留旧记忆；
 * 抉择算失败一次，下次调度重发，第二次失败才代选。只改状态、不推进环节：
 * 推进留给 resolveStalled，在调度时随普通动作提交，这样新产生的发言能同一事务写入。
 */
export function recover(script: ScriptData, previous: MatchState): MatchState {
  const state = clone(previous);
  const { stage } = state;
  for (const scope of liveScopes(state))
    if (scope.calling) {
      scope.silent += 1;
      scope.calling = null;
    }
  if (stage.type === 'groups' && stage.reportCalling) {
    stage.reportCalling = null;
    stage.reportIndex += 1;
  }
  if (stage.type === 'choice') {
    for (const seat of Object.keys(stage.calling))
      stage.attempts[seat] = (stage.attempts[seat] ?? 0) + 1;
    stage.calling = {};
    for (const seat of state.seats) {
      if ((stage.attempts[seat.id] ?? 0) < 2 || state.choices[seat.id]) continue;
      const choice = script.choices.find((item) => item.role === seat.role)!;
      state.choices[seat.id] = { option: choice.options[0]!.id, note: '', auto: true };
    }
  }
  if (stage.type === 'memory')
    for (const [seat, token] of Object.entries(stage.pending))
      if (token) delete stage.pending[seat];
  return state;
}

/** 恢复后可能停在“条件已满足但还没推进”的位置，这里把它推进下去。 */
export function resolveStalled(script: ScriptData, previous: MatchState): Transition | null {
  const { stage } = previous;
  if (previous.finished) return null;
  const stalled =
    (stage.type === 'choice' && previous.seats.every((seat) => previous.choices[seat.id])) ||
    (stage.type === 'memory' && Object.keys(stage.pending).length === 0) ||
    (stage.type === 'groups' &&
      stage.phase === 'report' &&
      stage.reportIndex >= stage.reporters.length);
  if (!stalled) return null;
  const state = clone(previous);
  const lines: MysteryLineInput[] = [];
  const current = state.stage;
  if (current.type === 'memory') {
    state.act = current.nextAct;
    state.step = 0;
    enterStep(script, state, lines);
  } else advance(script, state, lines);
  return { state, lines };
}

// ---------- 结局 ----------

/** 按抉择逐个结局模块选第一条满足的变体。 */
export function endingTexts(
  script: ScriptData,
  state: MatchState,
): { id: string; title?: string; text: string }[] {
  const parts: { id: string; title?: string; text: string }[] = [];
  for (const ending of script.endings) {
    const variant = ending.variants.find(
      (item) => !item.when || conditionMet(script, state, item.when),
    );
    if (variant)
      parts.push({
        id: ending.id,
        ...(ending.title ? { title: ending.title } : {}),
        text: script.texts[variant.text]!,
      });
  }
  if (script.epilogue) parts.push({ id: 'epilogue', text: script.texts[script.epilogue]! });
  return parts;
}
