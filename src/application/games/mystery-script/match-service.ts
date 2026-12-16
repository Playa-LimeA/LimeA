import { randomUUID } from 'node:crypto';
import type { GameMatchRecord, GameStore, MysteryLineRecord } from '../../ports/game-store.ts';
import type {
  GameCenterResponse,
  MysteryScriptRequest,
} from '../../../shared/contracts/game-center.ts';
import type { ScriptData } from '../../../shared/games/mystery-script/format.ts';
import type {
  MysteryCatalogItem,
  MysteryLineView,
  MysteryMatchSummary,
  MysteryMatchView,
  MysteryScopeView,
  MysteryScriptDetail,
  MysteryScriptSummary,
  MysteryStageView,
} from '../../../shared/games/mystery-script/view.ts';
import { createMatchRuntime, type MatchRuntime } from '../kernel/match-runtime.ts';
import {
  callCharacterModel,
  formatModelErrorCode,
  GameCenterError,
  type GameCharacterSource,
  type GameModelGateway,
  type SeatModelAssignment,
} from '../kernel/model-calls.ts';
import type { GameSpeech } from '../kernel/game-speech.ts';
import {
  choiceOutputSchema,
  choicePrompt,
  jsonSchemaOf,
  leakedHold,
  memoryOutputSchema,
  memoryPrompt,
  reportOutputSchema,
  reportPrompt,
  sayOutputSchema,
  sayPrompt,
  seatByRoleName,
} from './ai-prompts.ts';
import * as flow from './flow.ts';
import { fragmentsOf, activeHolds, knowledgeOf, lineVisible } from './knowledge.ts';

/**
 * 剧本杀对局服务：按流程解释器的结果调度角色调用、作废被插话打断的调用、
 * 把发言随动作同一事务写入、朗读与复盘请求。设计见 docs/games/mystery-script-design.md。
 */

export const GAME_ID = 'mystery-script' as const;
const RULE_VERSION = 1;
const CALL_CONCURRENCY = 3;
/** 只要流里还有数据就一直等；60 秒什么都没收到才算超时，10 分钟兜底。 */
const IDLE_TIMEOUT_MS = 60_000;
const TOTAL_TIMEOUT_MS = 600_000;
const MEMORY_LINES = 200;

const USER_COLOR = '#e2b04a';
const SEAT_COLORS = ['#f08a6c', '#6cc3a0', '#a98cf0', '#5aa9e6', '#e67fa8', '#9bbf4a', '#d9a15b'];

/** 已安装剧本包的读取口；由后台的剧本库实现。 */
export interface ScriptPackages {
  load(
    scriptId: string,
    digest: string,
  ): Promise<{ script: ScriptData; assets: Set<string> } | null>;
}

export interface ScriptLibraryPort extends ScriptPackages {
  list(): Promise<MysteryScriptSummary[]>;
  catalog(): Promise<MysteryCatalogItem[]>;
  catalogCover(scriptId: string, sha256: string): Promise<string | null>;
  install(scriptId: string, sha256: string): Promise<MysteryScriptSummary>;
  importFile(path: string): Promise<MysteryScriptSummary>;
  remove(scriptId: string): Promise<void>;
}

export interface MysteryScriptServiceOptions {
  store: GameStore;
  characters: GameCharacterSource;
  model: GameModelGateway;
  library: ScriptLibraryPort;
  emit: (view: MysteryMatchView) => void;
  now?: () => number;
  random?: () => number;
  log?: (message: string) => void;
  speech?: Pick<GameSpeech, 'speak' | 'profiles'>;
}

interface Extra {
  script: ScriptData | null;
  /** 当前这一幕的发言（按 lineNo 升序）。 */
  actLines: MysteryLineRecord[];
  controllers: Map<number, AbortController>;
}

type Runtime = MatchRuntime<flow.MatchState, Extra>;

interface MatchOptions {
  script: { id: string; digest: string };
  narratorProfileId: string | null;
}

const asset = (digest: string, path: string | undefined) =>
  path ? `limea-script://${digest}/${path}` : null;

function stepIdsOfAct(script: ScriptData, act: number): Set<string> {
  return new Set(script.flow[act]?.steps.map((step) => step.id) ?? []);
}

function flatStepIndex(script: ScriptData, state: flow.MatchState): number {
  let index = 0;
  for (let act = 0; act < state.act; act += 1) index += script.flow[act]!.steps.length;
  return index + state.step;
}

function toLineView(line: MysteryLineRecord): MysteryLineView {
  return {
    lineNo: line.lineNo,
    stepId: line.stepId,
    scope: line.scope,
    seatId: line.seatId,
    kind: line.kind,
    addressee: line.addressee,
    content: line.content,
  };
}

/** 每位角色的预计调用次数（设计 6.4）。 */
export function estimateCallsPerCharacter(script: ScriptData): number {
  const characters = Math.max(1, script.roles.length - 1);
  let total = 0;
  for (const [index, act] of script.flow.entries()) {
    for (const step of act.steps) {
      if (step.type === 'discuss') total += step.maxLines * 0.8;
      if (step.type === 'round') total += characters;
      if (step.type === 'groups') {
        const groups = Array.isArray(step.groups) ? step.groups.length : step.groups;
        total += groups * step.maxLines * 0.8 + (step.report ? groups : 0);
      }
      if (step.type === 'choice') total += characters;
    }
    if (index + 1 < script.flow.length) total += characters;
  }
  return Math.ceil((total * 1.1) / characters);
}

export function createMysteryScriptService(options: MysteryScriptServiceOptions) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const log = options.log ?? (() => undefined);

  async function loadLines(matchId: string, stepIds: Set<string>): Promise<MysteryLineRecord[]> {
    const lines: MysteryLineRecord[] = [];
    let after = 0;
    for (let page = 0; page < 20; page += 1) {
      const batch = await options.store.listMysteryLines({
        matchId,
        stepIds: [...stepIds],
        afterLineNo: after,
        limit: 500,
      });
      lines.push(...batch);
      if (batch.length < 500) break;
      after = batch.at(-1)!.lineNo;
    }
    return lines;
  }

  // ---------- 视图 ----------

  function scopeView(state: flow.MatchState, scope: flow.ScopeState): MysteryScopeView {
    const own = scope.members.includes(state.userSeat);
    return {
      scope: scope.scope,
      members: scope.members,
      lines: scope.lines,
      maxLines: scope.maxLines,
      done: scope.done,
      thinking: own ? (scope.calling?.seat ?? null) : null,
      addressee: own ? scope.addressee : null,
      mode: scope.mode ?? 'free',
      awaiting: own ? (scope.awaiting ?? null) : null,
      ready: own ? (scope.held?.seat ?? null) : null,
      turn: own && scope.mode === 'round' ? flow.roundNext(scope) : null,
    };
  }

  function stageView(script: ScriptData, state: flow.MatchState): MysteryStageView {
    const { stage } = state;
    const step = flow.stepAt(script, state);
    switch (stage.type) {
      case 'read':
      case 'narrate':
        return { type: stage.type };
      case 'discuss':
        return { type: 'discuss', scope: scopeView(state, stage.scope) };
      case 'groups': {
        const groups = state.groupsByStep[step.id] ?? [];
        return {
          type: 'groups',
          phase: stage.phase,
          groupCount:
            step.type === 'groups'
              ? Array.isArray(step.groups)
                ? step.groups.length
                : step.groups
              : 0,
          groups,
          scopes: stage.scopes.map((scope) => scopeView(state, scope)),
          reporter: stage.phase === 'report' ? (stage.reporters[stage.reportIndex] ?? null) : null,
          reportThinking: Boolean(stage.reportCalling),
        };
      }
      case 'perform': {
        const action = step.type === 'perform' ? step.actions[stage.action] : undefined;
        return {
          type: 'perform',
          action: !action
            ? null
            : 'recite' in action
              ? { kind: 'recite', seat: flow.seatOfRole(state, action.recite.role) ?? '' }
              : 'pause' in action
                ? { kind: 'pause', seconds: action.pause }
                : null,
        };
      }
      case 'choice': {
        const choice = script.choices.find(
          (item) => item.role === flow.roleOfSeat(state, state.userSeat),
        )!;
        const mine = state.choices[state.userSeat];
        return {
          type: 'choice',
          prompt: choice.prompt,
          options: choice.options,
          noteMaxChars: choice.noteMaxChars,
          submitted: Object.keys(state.choices),
          mine: mine ? { option: mine.option, note: mine.note } : null,
        };
      }
      case 'ending':
        return { type: 'ending', parts: flow.endingTexts(script, state) };
      case 'memory':
        return { type: 'memory', pending: Object.keys(stage.pending).length };
    }
  }

  function view(runtime: Runtime): MysteryMatchView {
    const { state } = runtime;
    const script = runtime.extra.script;
    const meta = runtime.record.options as MatchOptions;
    const roleOf = (id: string) => script?.roles.find((role) => role.id === id);
    const base = {
      id: runtime.id,
      sequence: runtime.record.sequence,
      status: runtime.status,
      unavailable: script ? null : (state.unavailable ?? 'missing'),
      script: {
        id: state.script.id,
        digest: state.script.digest,
        title: state.script.title,
        hostName: script?.host.name ?? '',
        hostPortrait: asset(meta.script.digest, script?.host.portrait),
      },
      seats: state.seats.map((seat) => ({
        id: seat.id,
        kind: seat.kind,
        ...(seat.characterId ? { characterId: seat.characterId } : {}),
        name: seat.name,
        role: seat.role,
        roleName: roleOf(seat.role)?.name ?? seat.role,
        portrait: asset(meta.script.digest, roleOf(seat.role)?.portrait),
        color: seat.color,
        ...(runtime.seatModels[seat.id]
          ? { modelLabel: runtime.seatModels[seat.id]!.label }
          : seat.kind === 'character' && runtime.modelLabel
            ? { modelLabel: runtime.modelLabel }
            : {}),
      })),
      userSeat: state.userSeat,
      finished: state.finished,
      modelCalls: runtime.modelCalls,
    };
    if (!script)
      return {
        ...base,
        act: { index: state.act, count: 0, id: '', title: '' },
        step: { id: '', type: '', title: null },
        stage: { type: 'read' },
        book: [],
        clues: [],
        lines: [],
        choices: {},
      };
    const step = flow.stepAt(script, state);
    const act = script.flow[state.act]!;
    const fragments = fragmentsOf(script, state, state.userSeat);
    const holds = new Set(activeHolds(script, state, fragments).map((hold) => hold.id));
    return {
      ...base,
      act: { index: state.act, count: script.flow.length, id: act.id, title: act.title },
      step: { id: step.id, type: step.type, title: step.title ?? null },
      stage: stageView(script, state),
      book: fragments.map((fragment) => ({
        id: fragment.id,
        title: fragment.title,
        text: fragment.text,
        advice: fragment.guide?.advice ?? null,
        holds: (fragment.guide?.hold ?? [])
          .filter((hold) => holds.has(hold.id))
          .map((hold) => hold.text),
      })),
      clues: state.revealed.flatMap((item) => {
        const clue = script.clues.find((entry) => entry.id === item.id);
        return clue
          ? [
              {
                id: clue.id,
                title: clue.title,
                text: clue.text,
                image: asset(meta.script.digest, clue.image),
                act: item.act,
              },
            ]
          : [];
      }),
      lines: runtime.extra.actLines
        .filter((line) => lineVisible(state, line, state.userSeat))
        .map(toLineView),
      choices:
        state.finished || state.stage.type === 'ending'
          ? state.choices
          : state.choices[state.userSeat]
            ? { [state.userSeat]: state.choices[state.userSeat]! }
            : {},
    };
  }

  function summary(record: GameMatchRecord): MysteryMatchSummary {
    const state = record.state as flow.MatchState;
    return {
      id: record.matchId,
      status: record.status === 'incompatible' ? 'abandoned' : record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      seatNames: record.seats.map((seat) => seat.displayName),
      title: state.script.title,
      roundIndex: state.act,
      roundCount: state.script.acts,
      unavailable: Boolean(state.unavailable),
    };
  }

  // ---------- 提交与调度 ----------

  async function commitTransition(
    runtime: Runtime,
    transition: flow.Transition,
    change: { seat: string | null; actor: 'user' | 'character' | 'system'; action: unknown },
    clientActionId: string | null = null,
  ): Promise<'ok' | 'duplicate'> {
    const result = await rt.commit(
      runtime,
      transition.state,
      { ...change, ...(transition.lines.length ? { mysteryLines: transition.lines } : {}) },
      clientActionId,
    );
    if (result === 'ok') {
      const script = runtime.extra.script!;
      const current = stepIdsOfAct(script, runtime.state.act);
      const at = now();
      runtime.extra.actLines = [
        ...runtime.extra.actLines,
        ...transition.lines.map((line) => ({
          ...line,
          actionSequence: runtime.record.sequence,
          createdAt: at,
        })),
      ].filter((line) => current.has(line.stepId));
    }
    reap(runtime);
    return result;
  }

  /** 中止令牌已经作废的在途调用，释放并发位。 */
  function reap(runtime: Runtime): void {
    const live = runtime.status === 'active' ? flow.liveTokens(runtime.state) : new Set<number>();
    for (const [token, controller] of runtime.extra.controllers)
      if (!live.has(token)) controller.abort(new Error('game-call-stale'));
  }

  async function schedule(runtime: Runtime): Promise<void> {
    const script = runtime.extra.script;
    if (runtime.status !== 'active' || !script || runtime.state.finished) return;
    for (let guard = 0; guard < 4; guard += 1) {
      const stalled = flow.resolveStalled(script, runtime.state);
      if (!stalled) break;
      await commitTransition(runtime, stalled, {
        seat: null,
        actor: 'system',
        action: { op: 'resolve' },
      });
    }
    const claim = flow.claimWork(runtime.state);
    if (!claim.work.length) return;
    await rt.commit(runtime, claim.state, {
      seat: null,
      actor: 'system',
      action: {
        op: 'schedule',
        work: claim.work.map((item) => ({ kind: item.kind, seat: item.seat })),
      },
    });
    for (const work of claim.work) enqueue(runtime, work);
  }

  function settle(runtime: Runtime, apply: () => Promise<void>): Promise<void> {
    return rt
      .serial(runtime, async () => {
        if (runtime.status !== 'active' || runtime.state.finished || !runtime.extra.script) return;
        await apply();
        await schedule(runtime);
        rt.publish(runtime);
      })
      .catch((error: unknown) =>
        log(`[game-center] 写入剧本杀结果失败：${formatModelErrorCode(error)}`),
      );
  }

  async function ask(
    runtime: Runtime,
    signal: AbortSignal,
    input: { seat: string; purpose: string; prompt: string; schema: Record<string, unknown> },
  ): Promise<unknown> {
    const script = runtime.extra.script!;
    return callCharacterModel({ store: options.store, model: options.model, now }, runtime, {
      seat: input.seat,
      purpose: input.purpose,
      round: flatStepIndex(script, runtime.state),
      prompt: input.prompt,
      schema: input.schema,
      timeoutMs: TOTAL_TIMEOUT_MS,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      reasoning: 'model-default',
      signal,
    });
  }

  function enqueue(runtime: Runtime, work: flow.CharacterWork): void {
    runtime.queue.enqueue({
      priority: work.kind === 'say' ? 0 : 1,
      run: async (queueSignal) => {
        // 排队期间被插话或换环节作废的调用不再发出。
        if (runtime.status !== 'active' || !flow.liveTokens(runtime.state).has(work.token)) return;
        const controller = new AbortController();
        runtime.extra.controllers.set(work.token, controller);
        const signal = AbortSignal.any([queueSignal, controller.signal]);
        try {
          await perform(runtime, work, signal);
        } finally {
          runtime.extra.controllers.delete(work.token);
        }
      },
    });
  }

  async function perform(runtime: Runtime, work: flow.CharacterWork, signal: AbortSignal) {
    const script = runtime.extra.script!;
    const snapshot = runtime.state;
    const lines = runtime.extra.actLines;
    switch (work.kind) {
      case 'say': {
        const scope = flow.liveScopes(snapshot).find((item) => item.scope === work.scope);
        if (!scope) return;
        const known = knowledgeOf(script, snapshot, work.seat, lines);
        const addressedBy =
          scope.addressee === work.seat
            ? ([...known.lines].reverse().find((line) => line.addressee === work.seat)?.seatId ??
              null)
            : null;
        const step = flow.stepAt(script, snapshot);
        const base = sayPrompt(script, snapshot, known, {
          group: scope.scope === 'public' ? null : scope.members,
          addressedBy,
          topic: step.type === 'round' ? step.topic : null,
        });
        let result: flow.SpeechResult = { say: null, to: null };
        let feedback = '';
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const parsed = sayOutputSchema.parse(
              await ask(runtime, signal, {
                seat: work.seat,
                purpose: 'script-say',
                prompt: feedback ? `${base}\n\n${feedback}` : base,
                schema: jsonSchemaOf(sayOutputSchema),
              }),
            );
            const text = parsed.pass ? null : parsed.say?.trim() || null;
            const leaked = text ? leakedHold(known, text) : null;
            if (leaked) {
              feedback = `上一次的发言提前说出了你现在还不能主动说的事（${leaked}）。请换一种说法，不要提到它。`;
              continue;
            }
            result = { say: text, to: seatByRoleName(script, snapshot, parsed.to) };
            break;
          } catch {
            if (signal.aborted) return;
            feedback = '上一次没有按要求输出 JSON，请按字段要求重新回答。';
          }
        }
        if (signal.aborted) return;
        await settle(runtime, async () => {
          const next = flow.applySay(script, runtime.state, work, result);
          if (next)
            await commitTransition(runtime, next, {
              seat: work.seat,
              actor: 'character',
              action: { op: 'say', scope: work.scope, silent: !result.say },
            });
        });
        return;
      }
      case 'report': {
        const stage = snapshot.stage;
        if (stage.type !== 'groups') return;
        const stepId = flow.stepAt(script, snapshot).id;
        const group = snapshot.groupsByStep[stepId]?.[work.group] ?? [];
        const own = lines.filter(
          (line) => line.stepId === stepId && line.scope === `group:${work.group}`,
        );
        const known = knowledgeOf(script, snapshot, work.seat, own);
        let text: string | null = null;
        try {
          const parsed = reportOutputSchema.parse(
            await ask(runtime, signal, {
              seat: work.seat,
              purpose: 'script-report',
              prompt: reportPrompt(script, snapshot, known, group),
              schema: jsonSchemaOf(reportOutputSchema),
            }),
          );
          text = parsed.say.trim() || null;
          if (text && leakedHold(known, text)) text = null;
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        await settle(runtime, async () => {
          const next = flow.applyReport(script, runtime.state, work, text);
          if (next)
            await commitTransition(runtime, next, {
              seat: work.seat,
              actor: 'character',
              action: { op: 'report', group: work.group },
            });
        });
        return;
      }
      case 'memory': {
        const known = knowledgeOf(script, snapshot, work.seat, lines, MEMORY_LINES);
        const actId = script.flow[snapshot.act]!.id;
        let memory: flow.SeatMemory | null = null;
        try {
          const parsed = memoryOutputSchema.parse(
            await ask(runtime, signal, {
              seat: work.seat,
              purpose: 'script-memory',
              prompt: memoryPrompt(script, snapshot, known),
              schema: jsonSchemaOf(memoryOutputSchema),
            }),
          );
          memory = {
            claims: parsed.claims.map((item) => ({ act: actId, text: item.text })),
            suspicions: parsed.suspicions,
            pressure: parsed.pressure,
          };
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        await settle(runtime, async () => {
          const next = flow.applyMemory(script, runtime.state, work, memory);
          if (next)
            await commitTransition(runtime, next, {
              seat: work.seat,
              actor: 'character',
              action: { op: 'memory', ok: Boolean(memory) },
            });
        });
        return;
      }
      case 'choice': {
        const known = knowledgeOf(script, snapshot, work.seat, lines);
        let result: { option: string; note: string } | null = null;
        try {
          result = choiceOutputSchema.parse(
            await ask(runtime, signal, {
              seat: work.seat,
              purpose: 'script-choice',
              prompt: choicePrompt(script, snapshot, known),
              schema: jsonSchemaOf(choiceOutputSchema),
            }),
          );
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        await settle(runtime, async () => {
          const next = flow.applyChoice(script, runtime.state, work, result);
          if (next)
            await commitTransition(runtime, next, {
              seat: work.seat,
              actor: 'character',
              action: { op: 'choice', ok: Boolean(result) },
            });
        });
        return;
      }
    }
  }

  const rt = createMatchRuntime<flow.MatchState, MysteryMatchView, Extra>({
    game: GAME_ID,
    ruleVersion: RULE_VERSION,
    callConcurrency: CALL_CONCURRENCY,
    store: options.store,
    now,
    emit: options.emit,
    // 剧本包读不出来时不抛错：对局照常暂停，状态里记下原因，继续时再检查（设计 7.5）。
    loadExtra: async (record) => {
      const meta = record.options as MatchOptions;
      const loaded = await options.library
        .load(meta.script.id, meta.script.digest)
        .catch(() => null);
      const state = record.state as flow.MatchState;
      const actLines = loaded
        ? await loadLines(record.matchId, stepIdsOfAct(loaded.script, state.act))
        : [];
      return { script: loaded?.script ?? null, actLines, controllers: new Map() };
    },
    isFinished: (state) => state.finished,
    eventsOf: (state) => ({ act: state.act, step: state.step, stage: state.stage.type }),
    resultOf: (state) => ({ choices: state.choices }),
    view,
    schedule,
    onPause: (runtime) => flow.pause(runtime.state),
    onRecover: (runtime) => {
      const script = runtime.extra.script;
      if (!script) return { ...runtime.state, unavailable: 'missing' };
      const { unavailable: _old, ...rest } = flow.recover(script, runtime.state);
      return rest;
    },
  });

  // ---------- 请求 ----------

  function requireActive(runtime: Runtime) {
    if (runtime.status !== 'active') throw new GameCenterError('game-not-active');
    if (!runtime.extra.script) throw new GameCenterError('game-script-unavailable');
  }

  function userAct(
    input: { matchId: string; clientActionId: string },
    action: unknown,
    transition: (script: ScriptData, state: flow.MatchState) => flow.Transition | null,
  ): Promise<MysteryMatchView> {
    return rt.act(
      input.matchId,
      async (runtime) => {
        requireActive(runtime);
        const next = transition(runtime.extra.script!, runtime.state);
        if (!next) throw new GameCenterError('game-rule');
        await commitTransition(
          runtime,
          next,
          { seat: runtime.state.userSeat, actor: 'user', action },
          input.clientActionId,
        );
      },
      input.clientActionId,
    );
  }

  async function scriptDetail(scriptId: string, digest: string): Promise<MysteryScriptDetail> {
    const loaded = await options.library.load(scriptId, digest);
    const listed = (await options.library.list()).find(
      (item) => item.scriptId === scriptId && item.digest === digest,
    );
    if (!loaded || !listed) throw new GameCenterError('game-script-unavailable');
    const { script } = loaded;
    return {
      ...listed,
      credits: script.credits ?? null,
      contentWarning: script.contentWarning ?? null,
      host: { name: script.host.name, portrait: asset(digest, script.host.portrait) },
      roles: script.roles.map((role) => ({
        id: role.id,
        name: role.name,
        gender: role.gender,
        summary: role.summary,
        portrait: asset(digest, role.portrait),
      })),
      acts: script.flow.map((act) => ({ id: act.id, title: act.title })),
      estimatedCallsPerCharacter: estimateCallsPerCharacter(script),
    };
  }

  async function createMatch(
    input: Extract<MysteryScriptRequest, { op: 'create-match' }>,
  ): Promise<MysteryMatchView> {
    const loaded = await options.library.load(input.scriptId, input.digest);
    const listed = (await options.library.list()).find(
      (item) => item.scriptId === input.scriptId && item.digest === input.digest,
    );
    if (!loaded || !listed || listed.broken) throw new GameCenterError('game-script-unavailable');
    const { script } = loaded;
    const roles = script.roles.map((role) => role.id);
    if (!roles.includes(input.userRole)) throw new GameCenterError('game-invalid-request');
    const others = roles.filter((role) => role !== input.userRole);
    const castIds = others.map((role) => input.cast[role]);
    if (
      castIds.some((id) => !id) ||
      new Set(castIds).size !== castIds.length ||
      Object.keys(input.cast).some((role) => !others.includes(role))
    )
      throw new GameCenterError('game-invalid-request');
    const library = await options.characters.list();
    const picked = castIds.map((characterId) => {
      const found = library.find((item) => item.characterId === characterId);
      if (!found) throw new GameCenterError('game-character-missing');
      return found;
    });
    const model = await options.model.describe();
    const seatModels = new Map<string, SeatModelAssignment>();
    for (const characterId of castIds) {
      const selection = input.models?.[characterId!];
      const info = selection ? await options.model.describe(selection) : model;
      if (!info) throw new GameCenterError('game-model-unavailable');
      seatModels.set(characterId!, { ...(selection ? { selection } : {}), label: info.label });
    }
    const seats: flow.SeatState[] = [
      {
        id: 'user',
        kind: 'user',
        name: input.userName?.trim().slice(0, 36) || '你',
        role: input.userRole,
        color: USER_COLOR,
      },
      ...picked.map((item, index) => ({
        id: `c${index + 1}`,
        kind: 'character' as const,
        characterId: item.characterId,
        name: item.name.slice(0, 36) || '角色',
        role: others[index]!,
        color: SEAT_COLORS[index % SEAT_COLORS.length]!,
      })),
    ];
    const created = flow.createMatch({
      script,
      digest: input.digest,
      seats,
      seed: Math.floor(random() * 2 ** 32),
    });
    const id = randomUUID().replaceAll('-', '');
    await options.store.createGameMatch({
      matchId: id,
      game: GAME_ID,
      ruleVersion: RULE_VERSION,
      options: {
        script: { id: script.id, digest: input.digest },
        narratorProfileId: input.narratorProfileId ?? null,
        modelLabel: model?.label ?? '',
        seatModels: Object.fromEntries(
          seats.flatMap((seat) =>
            seat.characterId && seatModels.has(seat.characterId)
              ? [[seat.id, seatModels.get(seat.characterId)!]]
              : [],
          ),
        ),
      },
      // 开局写入的发言（第一个环节可能是旁白）随第一次提交一起写，先存进入第一环节前的状态。
      state: created.state,
      seats: seats.map((seat, position) => {
        const character = picked.find((item) => item.characterId === seat.characterId);
        return {
          seatId: seat.id,
          position,
          kind: seat.kind,
          ...(character
            ? { characterId: character.characterId, characterRevision: character.revision }
            : {}),
          displayName: seat.name,
        };
      }),
      now: now(),
    });
    const runtime = await rt.load(id);
    await rt.serial(runtime, async () => {
      if (created.lines.length)
        await commitTransition(runtime, created, {
          seat: null,
          actor: 'system',
          action: { op: 'open' },
        });
      await schedule(runtime);
    });
    return view(runtime);
  }

  async function speak(input: Extract<MysteryScriptRequest, { op: 'speak' }>): Promise<string> {
    if (!options.speech) throw new GameCenterError('game-speech-unavailable');
    const runtime = await rt.load(input.matchId);
    requireActive(runtime);
    const line = runtime.extra.actLines.find((item) => item.lineNo === input.lineNo);
    // 只读当前这一幕、用户看得到、状态为 shown 的发言；用户自己的话不读。
    if (!line || !lineVisible(runtime.state, line, runtime.state.userSeat))
      throw new GameCenterError('game-invalid-request');
    if (line.seatId === runtime.state.userSeat) throw new GameCenterError('game-invalid-request');
    if (line.seatId) {
      const seat = runtime.state.seats.find((item) => item.id === line.seatId);
      if (seat?.kind !== 'character' || !seat.characterId)
        throw new GameCenterError('game-invalid-request');
      return options.speech.speak({ characterId: seat.characterId, text: line.content });
    }
    const narrator = (runtime.record.options as MatchOptions).narratorProfileId;
    if (!narrator) throw new GameCenterError('game-speech-no-voice');
    return options.speech.speak({ profileId: narrator, text: line.content });
  }

  async function request(input: MysteryScriptRequest): Promise<GameCenterResponse> {
    switch (input.op) {
      case 'list-scripts':
        return { op: 'mystery-scripts', scripts: await options.library.list() };
      case 'script-detail':
        return { op: 'mystery-script', script: await scriptDetail(input.scriptId, input.digest) };
      case 'catalog':
        return { op: 'mystery-catalog', items: await options.library.catalog() };
      case 'catalog-cover':
        return {
          op: 'mystery-cover',
          dataUrl: await options.library.catalogCover(input.scriptId, input.sha256),
        };
      case 'install-script':
        await options.library.install(input.scriptId, input.sha256);
        return { op: 'mystery-scripts', scripts: await options.library.list() };
      case 'import-script':
        if (!input.path) throw new GameCenterError('game-invalid-request');
        await options.library.importFile(input.path);
        return { op: 'mystery-scripts', scripts: await options.library.list() };
      case 'remove-script':
        await options.library.remove(input.scriptId);
        return { op: 'mystery-scripts', scripts: await options.library.list() };
      case 'narrator-voices': {
        const result = options.speech
          ? await options.speech.profiles()
          : { enabled: false, profiles: [] };
        return { op: 'narrator-voices', ...result, selected: null };
      }
      case 'list-matches': {
        const records = await options.store.listGameMatches({ game: GAME_ID, limit: 20 });
        return { op: 'list-matches', game: GAME_ID, matches: records.map(summary) };
      }
      case 'create-match':
        return { op: 'match', game: GAME_ID, view: await createMatch(input) };
      case 'get-match':
        return { op: 'match', game: GAME_ID, view: view(await rt.load(input.matchId)) };
      case 'pause':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status === 'active') await rt.pauseOne(runtime);
          }),
        };
      case 'resume':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status !== 'paused') return;
            if (!runtime.extra.script) {
              // 用户可能已经重新安装了同一版本。
              const meta = runtime.record.options as MatchOptions;
              const loaded = await options.library.load(meta.script.id, meta.script.digest);
              if (!loaded) throw new GameCenterError('game-script-unavailable');
              runtime.extra.script = loaded.script;
              runtime.extra.actLines = await loadLines(
                runtime.id,
                stepIdsOfAct(loaded.script, runtime.state.act),
              );
            }
            const { unavailable: _old, ...state } = runtime.state;
            await rt.commit(
              runtime,
              state,
              { seat: null, actor: 'user', action: { op: 'resume' } },
              null,
              'active',
            );
          }),
        };
      case 'abandon':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status !== 'active' && runtime.status !== 'paused') return;
            runtime.queue.abortAll();
            await rt.commit(
              runtime,
              flow.pause(runtime.state),
              { seat: null, actor: 'user', action: { op: 'abandon' } },
              null,
              'abandoned',
            );
          }),
        };
      case 'delete-match':
        await rt.deleteMatch(input.matchId);
        return { op: 'deleted' };
      case 'advance':
        return {
          op: 'match',
          game: GAME_ID,
          view: await userAct(input, { op: 'advance' }, (script, state) => {
            const result = flow.userAdvance(script, state);
            return 'error' in result ? null : result;
          }),
        };
      case 'say':
        return {
          op: 'match',
          game: GAME_ID,
          view: await userAct(input, { op: 'say' }, (script, state) =>
            flow.userSay(script, state, {
              text: input.text,
              to: input.to ? (flow.seatOfRole(state, input.to) ?? null) : null,
            }),
          ),
        };
      case 'next':
        return {
          op: 'match',
          game: GAME_ID,
          view: await userAct(input, { op: 'next', lineNo: input.lineNo }, (script, state) =>
            flow.userNext(script, state, input.lineNo),
          ),
        };
      case 'pass':
        return {
          op: 'match',
          game: GAME_ID,
          view: await userAct(input, { op: 'pass' }, (_script, state) => {
            const next = flow.userPass(state);
            return next ? { state: next, lines: [] } : null;
          }),
        };
      case 'choose-group':
        return {
          op: 'match',
          game: GAME_ID,
          view: await userAct(input, { op: 'choose-group', group: input.group }, (script, state) =>
            flow.chooseGroup(script, state, input.group),
          ),
        };
      case 'report':
        return {
          op: 'match',
          game: GAME_ID,
          view: await userAct(input, { op: 'report' }, (script, state) =>
            flow.userReport(script, state, input.text),
          ),
        };
      case 'choose':
        return {
          op: 'match',
          game: GAME_ID,
          view: await userAct(input, { op: 'choose' }, (script, state) =>
            flow.userChoose(script, state, { option: input.option, note: input.note }),
          ),
        };
      case 'lines': {
        const runtime = await rt.load(input.matchId);
        const lines = await options.store.listMysteryLines({
          matchId: input.matchId,
          afterLineNo: input.afterLineNo,
          limit: input.limit,
        });
        return {
          op: 'mystery-lines',
          lines: lines
            .filter((line) => lineVisible(runtime.state, line, runtime.state.userSeat))
            .map(toLineView),
        };
      }
      case 'review': {
        const runtime = await rt.load(input.matchId);
        const script = runtime.extra.script;
        if (!runtime.state.finished || !script) throw new GameCenterError('game-rule');
        return {
          op: 'mystery-review',
          review: {
            books: runtime.state.seats.map((seat) => ({
              seatId: seat.id,
              role: seat.role,
              fragments: script.roles
                .find((role) => role.id === seat.role)!
                .book.map((fragment) => ({ title: fragment.title, text: fragment.text })),
            })),
            choices: runtime.state.choices,
          },
        };
      }
      case 'speak':
        return { op: 'speech-accepted', requestId: await speak(input) };
    }
  }

  return {
    request,
    summary,
    pauseAll: rt.pauseAll,
    recover: rt.recover,
    close: rt.close,
  };
}

export type MysteryScriptService = ReturnType<typeof createMysteryScriptService>;
