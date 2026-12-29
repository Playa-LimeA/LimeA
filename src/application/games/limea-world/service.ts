import { randomInt, randomUUID } from 'node:crypto';
import { monthEnd } from '../../../shared/games/limea-world/calendar.ts';
import { z } from 'zod';
import { chatReplyLimit, chatReplySchema } from '../../../shared/games/limea-world/chat-reply.ts';
import type { InviteReply } from '../../../shared/games/limea-world/chat-invite.ts';
import type { ReplyTable } from '../../../shared/games/reply-table.ts';
import type { ChatPost, ListAssets } from '../../../shared/games/limea-world/chat-post.ts';
import type {
  ChatDecision,
  ChatProposal,
  ChatRevision,
} from '../../../shared/games/limea-world/chat-proposal.ts';
import {
  lastDay,
  roles,
  staff,
  type Role,
  type WorldActivity,
  type WorldRequest,
  type WorldReplyFailure,
  type WorldSummary,
  type WorldView,
} from '../../../shared/games/limea-world/world.ts';
import type {
  GameMatchRecord,
  GameSeatRecord,
  GameStore,
  WorldTransfer,
} from '../../ports/game-store.ts';
import type { RoutedGameService } from '../kernel/game-router.ts';
import { createMatchRuntime, type MatchRuntime } from '../kernel/match-runtime.ts';
import { mailActor, mailStep, pendingMail } from './handoffs.ts';
import { validStaffing } from '../../../shared/games/limea-world/staffing.ts';
import {
  callCharacterModel,
  GameCenterError,
  type GameCharacterSource,
  type GameModelGateway,
  type SeatModelAssignment,
} from '../kernel/model-calls.ts';
import {
  chatAnswer,
  decisionReply,
  prompt,
  proposalReply,
  revisionReply,
  responseFor,
  type ResponseData,
} from './agents.ts';
import {
  currentFollowup,
  inviteRoles,
  isGreeting,
  nextSpeaker,
  pendingSpeakers,
  recordSpeech,
} from './discussion.ts';
import { createWebLookup, verifiedCatalog, catalogIdentity } from './web-lookup.ts';
import { openBusiness } from './economy.ts';
import { initialCommerce } from './commerce.ts';
import { initialDelegation } from '../../../shared/games/limea-world/delegation.ts';
import {
  directorCommand,
  defaultSpeechCallLimit,
  speechFollowups,
  callSettings,
  callLimitSchema,
  validLimit,
  initialDirector,
  type DirectorCommand,
} from '../../../shared/games/limea-world/director.ts';
import { actDelegation } from './delegation.ts';
import {
  prepareTurn,
  finishTurn,
  specialistInput,
  usageOf,
  remaining,
  needsReply,
} from './specialists.ts';
import { decisionRequest, decisionTarget } from './proposal-decision.ts';
import { listPostAssets, postRequest, publicationReply } from './publications.ts';
import { revisionRequest, revisionTarget } from './proposal-revision.ts';
import {
  canSubmitProposal,
  businessCommand,
  initial,
  turnMessages,
  type State,
  type Turn,
} from './rules.ts';

interface Deps {
  store: GameStore;
  model: GameModelGateway;
  characters: GameCharacterSource;
  emit: (view: WorldView) => void;
  log: (message: string) => void;
}
type Live = {
  catalog: ReturnType<typeof verifiedCatalog>;
  preview: { text: string; revision: number } | null;
  activity?: WorldActivity;
};
type Runtime = MatchRuntime<State, Live>;
const game = 'limea-world';
const now = () => Date.now();

// 存档和界面只用固定分类，不能带出供应商错误原文、工具参数或角色提示。
function replyFailure(error: unknown): WorldReplyFailure | undefined {
  if (!(error instanceof Error)) return;
  if (error.name === 'TimeoutError' || error.message === 'private-model-idle-timeout')
    return 'timeout';
  if (error.message === 'game-model-unavailable') return 'unavailable';
  if (error.message === 'private-model-request-failed') return 'request';
  if (
    /^(game-reply-invalid-|private-model-(invalid-result|output-limit|incomplete))/.test(
      error.message,
    )
  )
    return 'format';
}
function supportsMatch(record: GameMatchRecord) {
  const state = record.state as State | null;
  if (!state || !Array.isArray(state.projects) || !Number.isSafeInteger(state.day) || state.day < 1)
    return false;
  if (state.callLimit !== undefined && !callLimitSchema.safeParse(state.callLimit).success)
    return false;
  if (record.ruleVersion === 4) {
    const { director, delegation } = state;
    if (
      (state.staffing !== undefined && !validStaffing(state)) ||
      !director ||
      !directorCommand.safeParse({
        kind: 'director',
        limits: director.limits,
        speechCallLimit: director.speechCallLimit,
        model: director.model,
      }).success ||
      !Array.isArray(director.judgements) ||
      !Array.isArray(delegation?.tickets) ||
      !Array.isArray(delegation?.drafts) ||
      record.modelCallGroups?.reduce((sum, g) => sum + g.calls, 0) !== record.modelCalls
    )
      return false;
  } else if (state.director || state.delegation || state.staffing || state.handoffs) return false;
  if (record.ruleVersion === 1) return !state.market && !state.economy && !state.commerce;
  if (record.ruleVersion === 2 && state.commerce) return false;
  if (record.ruleVersion === 3 || record.ruleVersion === 4) {
    const c = state.commerce;
    if (
      !c ||
      !Array.isArray(c.hosting?.domains) ||
      !Array.isArray(c.hosting?.versions) ||
      !Array.isArray(c.hosting?.live) ||
      !Array.isArray(c.shop?.licenses) ||
      !Array.isArray(c.promotions?.campaigns) ||
      !Array.isArray(c.promotions?.orders)
    )
      return false;
  }
  const pack = lockedPack(record);
  return (
    [2, 3, 4].includes(record.ruleVersion) &&
    !!state.market &&
    !!state.economy &&
    Array.isArray(state.market.offers) &&
    (state.market.months === undefined || Array.isArray(state.market.months)) &&
    Array.isArray(state.economy.pending) &&
    Number.isInteger(pack?.version) &&
    typeof pack?.sha256 === 'string'
  );
}
function lockedPack(record: GameMatchRecord) {
  return (record.options as { pack?: { version: number; sha256: string } } | null)?.pack;
}
function summary(record: GameMatchRecord): WorldSummary {
  const state = record.state as State;
  const pack = lockedPack(record);
  return {
    ...(record.ruleVersion >= 2 && pack ? { market: true, packVersion: pack.version } : {}),
    id: record.matchId,
    company: state.company,
    cash: state.cash,
    roundIndex: state.day - 1,
    roundCount: state.market ? monthEnd(state.day) : lastDay,
    seatNames: record.seats.map((x) => x.displayName),
    updatedAt: record.updatedAt,
    status: record.status,
  };
}
function nextActor(t: Turn) {
  if (t.handoff || t.contact) return mailActor(t);
  if (t.work?.kind === 'judge') return 'press';
  if (t.work?.kind === 'employee') return t.work.request.role;
  return nextSpeaker(t);
}

// 每次只观察一个席位。首段和纠正清空立即展示，其余合并，避免逐字推送整个对局。
function observeReply(
  run: Runtime,
  task: Turn,
  seat: Role,
  signal: AbortSignal,
  publish: () => void,
) {
  let stopped = false;
  let latest = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSent = 0;
  const active = () =>
    !stopped &&
    !signal.aborted &&
    run.status === 'active' &&
    run.state.taskState === task &&
    !task.failed &&
    nextActor(task) === seat;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    const previous = run.extra.preview;
    if (!active() || latest === (previous?.text ?? '')) return;
    run.extra.preview = { text: latest, revision: (previous?.revision ?? 0) + 1 };
    lastSent = now();
    publish();
  }
  function update(text: string) {
    if (!active() || text.length > chatReplyLimit) return;
    latest = text.trimStart();
    const wait = lastSent + 60 - now();
    if (!latest || !run.extra.preview?.text || wait <= 0) flush();
    else timer ??= setTimeout(flush, wait);
  }
  function activity(kind: WorldActivity) {
    if (!active()) return;
    clearTimeout(timer);
    timer = undefined;
    latest = '';
    run.extra.activity = kind;
    // 同一条发言内也要压过先前的草稿和迟到的发送回执。
    run.extra.preview = { text: '', revision: (run.extra.preview?.revision ?? 0) + 1 };
    publish();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    run.extra.preview = null;
    delete run.extra.activity;
  }
  signal.addEventListener('abort', stop, { once: true });
  return { update, activity, stop };
}

function view(rt: Runtime): WorldView {
  const {
    taskState: t,
    company,
    day,
    cash,
    followers,
    closed,
    people,
    projects,
    ledger,
    posts,
    messages,
    log,
    heat,
    rivals,
    market,
  } = rt.state;
  const { callLimit, limits } = callSettings(rt.state);
  const role = t && nextActor(t);
  const followup = t && currentFollowup(t);
  const total = t ? t.actors.length + (t.followups?.length ?? 0) : 0;
  const batch = t?.work?.kind === 'judge' ? t.work : null;
  const work =
    batch?.batches[batch.index]?.role ??
    (t?.work?.kind === 'employee'
      ? t.work.request.kind === 'build'
        ? 'build'
        : 'order'
      : undefined);
  return {
    company,
    day,
    cash,
    followers,
    closed,
    people,
    projects,
    ledger,
    posts,
    messages,
    log,
    heat,
    rivals,
    ...(market ? { market } : {}),
    ...(rt.state.handoffs ? { handoffs: rt.state.handoffs } : {}),
    ...(rt.state.staffing ? { staffing: rt.state.staffing } : {}),
    ...(rt.state.commerce ? { commerce: rt.state.commerce } : {}),
    ...(rt.state.director && rt.state.delegation
      ? {
          director: {
            ...rt.state.director,
            speechCallLimit: rt.state.director.speechCallLimit ?? defaultSpeechCallLimit,
            limits,
          },
          delegation: rt.state.delegation,
          usage: usageOf(rt),
        }
      : {}),
    id: rt.id,
    status: rt.status,
    sequence: rt.record.sequence,
    calls: rt.modelCalls,
    callLimit,
    task:
      t && role
        ? {
            failed: t.failed,
            ...(t.failed && t.failure ? { failure: t.failure } : {}),
            role,
            ...(work ? { work } : {}),
            step: batch ? batch.index + 1 : total - pendingSpeakers(t).length + 1,
            total: batch ? batch.batches.length : total,
            ...(t.command.kind === 'ask'
              ? {
                  room: t.command.role,
                  ...(followup ? { followupFrom: followup.from } : {}),
                  ...(rt.extra.activity ? { activity: rt.extra.activity } : {}),
                  ...(t.handoff ? { handoff: t.handoff } : {}),
                  pendingMessages:
                    t.handoff || t.contact
                      ? pendingMail(rt.state, t)
                      : turnMessages(rt.state, t, role),
                  ...(rt.extra.preview ? { preview: rt.extra.preview } : {}),
                }
              : {}),
          }
        : null,
  };
}
async function modelLabel(deps: Deps, model: DirectorCommand['model']) {
  if (!model) return '';
  const info = await deps.model.describe(model, true);
  if (!info) throw new GameCenterError('game-model-unavailable');
  return info.label;
}

async function create(deps: Deps, input: Extract<WorldRequest, { op: 'create-match' }>) {
  if (
    (input.worldModel || input.opening || input.speechCallLimit !== undefined) &&
    input.market !== 'director'
  )
    throw new GameCenterError('game-invalid-request');
  if (
    input.market &&
    (!input.webCatalog ||
      input.assignments.some((a) => a.characterId && !staff.some((r) => r === a.role)))
  )
    throw new GameCenterError('game-invalid-request');
  const pack = input.market && input.webCatalog ? catalogIdentity(input.webCatalog) : null;
  const id = randomUUID();
  if (new Set(input.assignments.map((p) => p.role)).size !== input.assignments.length)
    throw new GameCenterError('game-invalid-request');
  const library = input.assignments.some((p) => p.characterId) ? await deps.characters.list() : [];
  const people: State['people'] = [];
  const seats: GameSeatRecord[] = [
    {
      seatId: 'owner',
      position: 0,
      kind: 'user',
      displayName: input.userName?.slice(0, 64) || '老板',
    },
  ];
  const seatModels: Record<string, SeatModelAssignment> = {};
  for (const role of roles) {
    const pick = input.assignments.find((x) => x.role === role);
    if (!pick?.characterId) {
      people.push({ role, name: '', instruction: '', model: '' });
      continue;
    }
    const card = library.find((x) => x.characterId === pick.characterId);
    if (!card) throw new GameCenterError('game-character-missing');
    const selection = input.models?.[pick.characterId];
    const info = await deps.model.describe(selection, input.market === 'director' && !!selection);
    if (!info) throw new GameCenterError('game-model-unavailable');
    seats.push({
      seatId: role,
      kind: 'character',
      position: seats.length,
      displayName: card.name.slice(0, 80),
      characterId: card.characterId,
      characterRevision: card.revision,
    });
    seatModels[role] = { label: info.label, ...(selection ? { selection } : {}) };
    people.push({ ...pick, name: card.name, model: info.label });
  }
  const state = initial(input.company, people, randomInt(0x100000000), input.opening);
  state.callLimit = input.callLimit ?? null;
  if (input.market === 'commerce' || input.market === 'director')
    state.commerce = initialCommerce();
  if (input.market === 'director') {
    const model = input.worldModel ?? null;
    state.director = initialDirector(model, await modelLabel(deps, model), input.speechCallLimit);
    state.delegation = initialDelegation();
    state.staffing = { hires: [] };
  }
  await deps.store.createGameMatch({
    matchId: id,
    game,
    ruleVersion: state.director ? 4 : state.commerce ? 3 : pack ? 2 : 1,
    seats,
    state: pack ? openBusiness(state) : state,
    options: {
      seatModels,
      ...(pack ? { pack: { version: pack.version, sha256: pack.sha256 } } : {}),
    },
    now: now(),
  });
  return id;
}

export function createWorldService(deps: Deps): RoutedGameService<WorldRequest> {
  const rt = createMatchRuntime<State, WorldView, Live>({
    game,
    ruleVersion: supportsMatch,
    callConcurrency: 1,
    store: deps.store,
    now,
    emit: deps.emit,
    loadExtra: (record) => {
      if (!supportsMatch(record)) throw new GameCenterError('game-invalid-request');
      return { preview: null, catalog: [] };
    },
    isFinished: (s) => s.closed,
    resultOf: (s) => ({
      cash: s.cash,
      followers: s.followers,
      ...(s.market ? { profit: s.market.profit, verdict: s.market.verdict } : {}),
    }),
    view,
    onPause: ({ state }) => ({
      ...state,
      taskState: state.taskState ? { ...state.taskState, failed: true } : null,
    }),
  });
  // 即使同一存档被同时重连，也只建立一条提交队列。
  const loading = new Map<string, Promise<Runtime>>();
  async function load(id: string) {
    const existing = loading.get(id);
    if (existing) return existing;
    const promise = rt.load(id);
    loading.set(id, promise);
    try {
      return await promise;
    } finally {
      loading.delete(id);
    }
  }
  function start(run: Runtime, id: string) {
    const catalog = run.extra.catalog;
    const current = () =>
      run.status === 'active' && run.state.taskState?.id === id && !run.state.taskState.failed;
    async function fail(error?: unknown) {
      await rt
        .serial(run, async () => {
          if (!current()) return;
          const failure = replyFailure(error);
          await rt.commit(
            run,
            {
              ...run.state,
              taskState: { ...run.state.taskState!, failed: true, ...(failure ? { failure } : {}) },
            },
            { actor: 'system', seat: null, action: { op: 'interrupted' } },
          );
          rt.publish(run);
        })
        .catch(() => deps.log('world-task-save-failed'));
    }
    run.queue.enqueue({
      priority: 0,
      onExpire: () => void fail(),
      run: async (signal) => {
        try {
          while (!signal.aborted && current()) {
            const task = run.state.taskState!;
            if (task.work) {
              const request = specialistInput(run, task.work, catalog);
              const value = await callCharacterModel({ ...deps, now }, run, {
                ...request,
                round: run.state.day,
                timeoutMs: 45000,
                signal,
              });
              const judge = task.work.kind === 'judge';
              await rt.serial(run, async () => {
                if (signal.aborted || !current() || run.state.taskState !== task) return;
                const worldTransfers: WorldTransfer[] = [];
                const state = finishTurn(run, task, worldTransfers, { value });
                await rt.commit(run, state, {
                  worldTransfers,
                  actor: judge ? 'system' : 'character',
                  seat: judge ? null : request.seat,
                  action: { op: request.purpose, id },
                });
                rt.publish(run);
              });
              continue;
            }
            const seat = nextActor(task)!;
            if (remaining(run) <= 0) {
              await fail();
              return;
            }
            const speechCallLimit = run.state.director?.speechCallLimit ?? defaultSpeechCallLimit;
            if (task.contact || task.handoff) {
              // 最多两项人事查询和一位收信人，收信人的答复单独计次。
              const spare = Math.min(3, remaining(run) - 1);
              const { request, consume } = mailStep(run.state, task, spare);
              const live = observeReply(run, task, seat, signal, () => rt.publish(run));
              const raw = await callCharacterModel({ ...deps, now }, run, {
                ...request,
                round: run.state.day,
                signal,
                timeoutMs: 45000 * Math.min(3, speechFollowups(spare, speechCallLimit) + 1),
                idleTimeoutMs: 45000,
                chatLoop: { spare, speechCallLimit, onActivity: live.activity },
              }).finally(live.stop);
              await rt.serial(run, async () => {
                if (signal.aborted || !current() || run.state.taskState !== task) return;
                const state = consume(raw);
                await rt.commit(run, state, {
                  actor: 'character',
                  seat,
                  action: { op: 'employee-letter', id },
                });
                rt.publish(run);
              });
              continue;
            }
            const response = responseFor(task, seat);
            const post = postRequest(task);
            const publisher = post?.seat === seat && post.kind !== 'clarify';
            const decision = post ? undefined : decisionTarget(run.state, task, seat);
            // 每个尚未发言的席位（含当前发言者）至少保留一次模型调用。
            const spare = Math.max(0, remaining(run) - pendingSpeakers(task).length);
            const followups = speechFollowups(spare, speechCallLimit);
            const chat = task.command.kind === 'ask';
            const greeting = isGreeting(task);
            const supplement = currentFollowup(task);
            const invites = spare > 0 ? inviteRoles(run.state, task, seat) : [];
            let invitation: InviteReply | undefined;
            const invite = (input: InviteReply) => {
              invitation = input;
              return { note: input.note };
            };
            const allowFollowup = chat && !greeting && !decision && followups > 0;
            const ordinaryChat =
              allowFollowup &&
              !post &&
              !decisionRequest(run.state, task) &&
              !revisionRequest(run.state, task);
            const web =
              ordinaryChat && !supplement
                ? createWebLookup(catalog, run.state, followups >= 2)
                : undefined;
            let table: ReplyTable | undefined;
            let assets: ResponseData['assets'];
            const listAssets = (query: ListAssets) => {
              const result = listPostAssets(query);
              assets = result.assets;
              return result.feedback;
            };
            let submission:
              | ReturnType<
                  | typeof proposalReply
                  | typeof revisionReply
                  | typeof decisionReply
                  | typeof publicationReply
                >
              | undefined;
            const publishPost = (input: ChatPost) => {
              submission = publicationReply(task, seat, input);
              return submission.reply;
            };
            const submitProposal = (input: ChatProposal) => {
              submission = proposalReply(input, seat);
              return submission.reply;
            };
            const reviseProposal = (input: ChatRevision) => {
              submission = revisionReply(run.state, task, seat, input);
              return submission.reply;
            };
            const decide = (input: ChatDecision) => {
              if (!decision) throw new Error('game-decision-unavailable');
              submission = decisionReply(run.state, task, seat, decision.kind, input);
              return submission.reply;
            };
            const live =
              task.command.kind === 'ask'
                ? observeReply(run, task, seat, signal, () => {
                    try {
                      rt.publish(run);
                    } catch {
                      deps.log('world-preview-publish-failed');
                    }
                  })
                : undefined;
            const raw = await callCharacterModel({ ...deps, now }, run, {
              seat,
              purpose: 'world-' + task.command.kind,
              round: run.state.day,
              prompt: prompt(run.state, task, seat, allowFollowup, !!web, invites),
              ...(web ? { web } : {}),
              schema: z.toJSONSchema(chat ? chatReplySchema : response),
              timeoutMs: 45000 * (run.state.director && allowFollowup ? followups + 1 : 1),
              ...(live && run.state.director
                ? {
                    idleTimeoutMs: 45000,
                    chatLoop: {
                      spare,
                      speechCallLimit,
                      allowCorrection:
                        ordinaryChat && task.command.kind === 'ask' && !task.command.attachmentId,
                      onActivity: live.activity,
                      ...(invites.length
                        ? { inviteReply: { roles: invites, submit: invite } }
                        : {}),
                    },
                  }
                : {}),
              ...(live ? { onReplyPreview: live.update } : {}),
              ...(!greeting && canSubmitProposal(run.state, task, seat) ? { submitProposal } : {}),
              ...(publisher && post.kind === 'publish' ? { publishPost } : {}),
              ...(publisher && allowFollowup && (post.kind === 'assets' || !post.attachmentId)
                ? { listAssets }
                : {}),
              ...(!post && revisionTarget(run.state, task, seat) ? { reviseProposal } : {}),
              ...(decision?.kind === 'approve' ? { approveProposal: decide } : {}),
              ...(decision?.kind === 'reject' ? { rejectProposal: decide } : {}),
              ...(!post && allowFollowup
                ? {
                    onReplyTable: (value: ReplyTable) => {
                      table = value;
                    },
                  }
                : {}),
              signal,
            }).finally(live?.stop);
            const answer: ResponseData = chat
              ? chatAnswer(raw, submission?.reply)
              : response.parse(raw);
            if (invitation && (submission || answer.note !== invitation.note))
              throw new Error('game-reply-invalid-invitation');
            if (table) answer.table = table;
            if (post?.kind === 'assets' && assets?.ids.length) answer.assets = assets;
            if (submission) {
              const { reply, ...action } = submission;
              if (answer.note !== reply.note || answer.title !== reply.title)
                throw new Error('game-proposal-mismatch');
              // 仅将游戏工具已校验的动作暂存在本轮，普通模型答复不能携带这些字段。
              Object.assign(answer, action);
            }
            await rt.serial(run, async () => {
              if (signal.aborted || !current()) return;
              const updated = recordSpeech(task, seat, answer, invitation?.role);
              const worldTransfers: WorldTransfer[] = [];
              const state = nextActor(updated)
                ? { ...run.state, taskState: updated }
                : finishTurn(run, updated, worldTransfers);
              await rt.commit(run, state, {
                worldTransfers,
                actor: 'character',
                seat,
                action: { op: 'response', id },
              });
              rt.publish(run);
            });
          }
        } catch (error) {
          if (!signal.aborted) await fail(error);
        }
      },
    });
  }

  async function act(run: Runtime, input: Extract<WorldRequest, { op: 'act' }>) {
    const cmd = input.command;
    if (run.record.ruleVersion >= 2 && !run.extra.catalog.length)
      throw new GameCenterError('game-invalid-request');
    const worldTransfers: WorldTransfer[] = [];
    if (run.status !== 'active') throw new GameCenterError('game-not-active');
    if (input.sequence !== run.record.sequence) throw new GameCenterError('game-conflict');
    const task = run.state.taskState;
    let next: State;
    if (cmd.kind === 'call-limit') {
      if (
        run.state.director ||
        (task && !task.failed) ||
        !validLimit(cmd.callLimit, run.modelCalls)
      )
        throw new GameCenterError('game-rule');
      next = { ...run.state, callLimit: cmd.callLimit };
    } else if (cmd.kind === 'director') {
      const director = run.state.director;
      if (!director || (task && !task.failed)) throw new GameCenterError('game-rule');
      const used = usageOf(run);
      const saved = callSettings(run.state);
      const callLimit = cmd.callLimit === undefined ? saved.callLimit : cmd.callLimit;
      const limits = {
        ...cmd.limits,
        daily: cmd.limits.daily === undefined ? saved.limits.daily : cmd.limits.daily,
      };
      if (
        !validLimit(callLimit, run.modelCalls) ||
        !validLimit(limits.site, used.site) ||
        !validLimit(limits.team, used.team) ||
        !validLimit(limits.world, used.world) ||
        !validLimit(limits.daily, used.today)
      )
        throw new GameCenterError('game-rule');
      const unchanged =
        director.model?.profileId === cmd.model?.profileId &&
        director.model?.offeringId === cmd.model?.offeringId;
      const label = unchanged ? director.label : await modelLabel(deps, cmd.model);
      next = {
        ...run.state,
        callLimit,
        director: {
          ...director,
          model: cmd.model,
          label,
          limits,
          speechCallLimit:
            cmd.speechCallLimit ?? director.speechCallLimit ?? defaultSpeechCallLimit,
        },
      };
    } else if (cmd.kind === 'delegate') {
      if (task || !run.state.delegation) throw new GameCenterError('game-rule');
      next = actDelegation(run.state, cmd, worldTransfers);
    } else if (cmd.kind === 'cancel' || cmd.kind === 'retry' || cmd.kind === 'local') {
      if (!task || (cmd.kind !== 'cancel' && !task.failed)) throw new GameCenterError('game-rule');
      if (cmd.kind === 'retry') {
        const required = task.work ? 1 : Math.max(1, pendingSpeakers(task).length);
        if (remaining(run, task.work) < required) throw new GameCenterError('game-rule');
        const { failure: _failure, ...pending } = task;
        next = { ...run.state, taskState: { ...pending, id: randomUUID(), failed: false } };
      } else
        next =
          cmd.kind === 'local'
            ? finishTurn(run, task, worldTransfers)
            : { ...run.state, taskState: null };
    } else if (
      cmd.kind === 'hire' ||
      cmd.kind === 'rest' ||
      cmd.kind === 'raise' ||
      cmd.kind === 'bid' ||
      cmd.kind === 'buy-license' ||
      cmd.kind === 'list' ||
      cmd.kind === 'shop' ||
      cmd.kind === 'hosting' ||
      cmd.kind === 'promotion'
    ) {
      next = businessCommand(run.state, cmd, worldTransfers);
    } else {
      if (task) throw new GameCenterError('game-rule');
      const turn = prepareTurn(run, cmd, randomUUID());
      next = needsReply(run, turn)
        ? { ...run.state, taskState: turn }
        : finishTurn(run, turn, worldTransfers);
    }
    const saved = await rt.commit(
      run,
      next,
      { seat: 'owner', actor: 'user', action: cmd, worldTransfers },
      input.clientActionId,
    );
    if (saved === 'duplicate') return;
    if (cmd.kind === 'cancel') run.queue.abortAll();
    if (next.taskState && !next.taskState.failed) start(run, next.taskState.id);
  }
  return {
    summary,
    supportsMatch,
    pauseAll: rt.pauseAll,
    recover: rt.recover,
    close: rt.close,
    async request(input) {
      if (input.op === 'list-matches') {
        const list = await deps.store.listGameMatches({ game, limit: 30 });
        return {
          op: 'list-matches',
          game,
          matches: list.filter(supportsMatch).map(summary),
        };
      }
      const catalog =
        input.op === 'create-match' || input.op === 'resume'
          ? verifiedCatalog(input.webCatalog)
          : undefined;
      const id = input.op === 'create-match' ? await create(deps, input) : input.matchId;
      const runtime = await load(id);
      if (input.op === 'resume' && runtime.record.ruleVersion >= 2) {
        const pack = lockedPack(runtime.record);
        const present = input.webCatalog ? catalogIdentity(input.webCatalog) : null;
        if (!pack || !present || present.version !== pack.version || present.sha256 !== pack.sha256)
          throw new GameCenterError('game-invalid-request');
      }
      if (input.op === 'create-match') runtime.extra.catalog = catalog!;
      if (input.op === 'get-match' || input.op === 'create-match')
        return { op: 'match', game, view: view(runtime) };
      const updated = await rt.act(
        id,
        async (run) => {
          if (input.op === 'act') await act(run, input);
          if (input.op === 'pause' && run.status === 'active') await rt.pauseOne(run);
          if (input.op === 'resume' && run.status === 'paused')
            await rt.commit(
              run,
              run.state,
              { actor: 'user', seat: 'owner', action: { op: 'resume' } },
              null,
              'active',
            );
          if (input.op === 'resume') run.extra.catalog = catalog!;
        },
        input.op === 'act' ? input.clientActionId : undefined,
      );
      return { op: 'match', game, view: updated };
    },
  };
}
