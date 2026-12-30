import { indicateGlow, type GlowFeedback } from './glow.ts';
import { gesture, indicate, type PointerFeedback } from './pointer.ts';
import { setTimeout as delay } from 'node:timers/promises';
import {
  computerSchemas,
  desktopSchemas,
  receipt,
  type ComputerHostRequest,
  type ComputerReply,
  type ComputerView,
  type DesktopAct,
} from '../../shared/contracts/computer-use.ts';
import type { Selection } from './controller.ts';
import type { Native } from './native.ts';
import type { GameBroker } from './game-input.ts';
import { stillMatches, visualPlan, type Probe, type Point } from './visual.ts';
import { isMasked, sameWindow, type DesktopFrame } from './desktop-frame.ts';
import { desktopPoint, inputGroup, type desktopInput } from './desktop-input.ts';
import type { WindowTarget } from './windows.ts';
export type DesktopSelection = Omit<Selection, 'target' | 'pickerGrant'> & {
  desktop: true;
  layout: string;
  grant: { source: 'picker' | 'settings'; route: string };
};
type Bind = Extract<ComputerHostRequest, { kind: 'bind' }>;
type Call = Extract<ComputerHostRequest, { kind: 'tool' }>;
export type DesktopControls = { pause(): void; resume(): Promise<void>; stop(): void };
type Indicator = {
  show(): Promise<void>;
  pause(value: boolean): void;
  reveal(value: boolean): void;
  live(): boolean;
  dispose(): void;
};
interface Options {
  pointer?: PointerFeedback;
  glow?: GlowFeedback;
  open(signal: AbortSignal): Promise<Pick<Native, 'ready' | 'dispose' | 'done'>>;
  probe: Pick<
    Probe,
    | 'normalDesktop'
    | 'inputTick'
    | 'idle'
    | 'held'
    | 'foregroundId'
    | 'activeInput'
    | 'atPoint'
    | 'activate'
    | 'guard'
  >;
  capture(signal: AbortSignal, keyword?: string): Promise<DesktopFrame>;
  input: ReturnType<typeof desktopInput>;
  bar(controls: DesktopControls): Indicator;
  layout(): string;
  verifyGame(target: WindowTarget): Promise<boolean>;
  openGame(target: WindowTarget, signal: AbortSignal): Promise<GameBroker>;
  writable(): boolean;
  sameRoute(): Promise<boolean>;
  invalidate(id: string, cancel: boolean): void;
}
export function createDesktopController(opts: Options, bind: Bind, selection: DesktopSelection) {
  const probe = opts.probe;
  const task: NonNullable<ComputerView['task']> = {
    desktop: true,
    sessionId: bind.sessionId,
    visual: true,
    continuous: true,
    actions: true,
    paused: false,
    screenshots: true,
    label: '整个桌面',
    events: [],
  };
  const life = new AbortController();
  let step = new AbortController(),
    epoch = 1,
    closed = false,
    busy = false,
    starting = true,
    resuming = false,
    authorizing = false;
  let paused: PromiseWithResolvers<void> | undefined, bar: Indicator | undefined;
  let native: Awaited<ReturnType<Options['open']>> | undefined;
  let last: DesktopFrame | undefined, tick: number | undefined;
  let game: { target: WindowTarget; broker: GameBroker; abort: AbortController } | undefined;
  const seen = new Set<string>();
  // 挂起（等用户回应）与暂停相互独立。
  let holds = 0,
    revealed = false,
    held: PromiseWithResolvers<void> | undefined;
  const log = (text: string) => {
    task.events.unshift(new Date().toLocaleTimeString() + '  ' + text);
    task.events.length = Math.min(30, task.events.length);
  };
  const reply = (result: ComputerReply['result'], frame?: DesktopFrame): ComputerReply => ({
    result,
    epoch,
    desktop: true,
    continuous: true,
    visual: true,
    ...(frame ? { observation: frame.data } : {}),
  });
  function clear() {
    last = undefined;
    delete task.image;
    delete task.at;
    delete task.summary;
  }
  function resetGame() {
    game?.abort.abort();
    game = undefined;
  }
  function stop(cancel: boolean) {
    if (closed) return;
    closed = true;
    epoch++;
    step.abort();
    life.abort();
    resetGame();
    paused?.resolve();
    held?.resolve();
    clear();
    bar?.dispose();
    opts.invalidate(bind.runId, cancel);
    if (native) void native.dispose().catch(() => {});
  }
  function pause(reason = '你已接管') {
    if (closed || (paused && !resuming)) return;
    if (starting || resuming) {
      stop(true);
      return;
    }
    epoch++;
    tick = undefined;
    step.abort();
    resetGame();
    clear();
    task.paused = true;
    paused = Promise.withResolvers<void>();
    bar?.pause(true);
    log(reason);
    opts.invalidate(bind.runId, false);
  }
  function check(signal: AbortSignal) {
    signal.throwIfAborted();
    if (closed || !opts.writable() || !bar?.live() || opts.layout() !== selection.layout) {
      stop(true);
      throw Error('桌面控制已失效');
    }
  }
  function verify(signal: AbortSignal) {
    check(signal);
    if (!probe.normalDesktop()) {
      stop(true);
      throw Error('系统桌面不可用');
    }
    if (tick !== undefined && (tick !== probe.inputTick() || probe.held())) {
      pause('检测到本机输入，已让出键鼠');
      throw Error('用户接管');
    }
  }
  function monitor() {
    if (closed || !bar) return;
    check(life.signal);
    if (!paused && !holds && !authorizing && !starting) {
      try {
        verify(step.signal);
      } catch {
        if (!paused) stop(true);
      }
    }
  }
  async function route(signal: AbortSignal) {
    if (!(await opts.sameRoute())) {
      stop(true);
      throw Error('模型已切换');
    }
    verify(signal);
  }
  async function settle(signal: AbortSignal) {
    tick = undefined;
    const deadline = Date.now() + 45000;
    while (!probe.idle() || probe.held()) {
      if (Date.now() > deadline) throw Error('等待本机输入结束超时');
      check(signal);
      await delay(80, undefined, { signal });
    }
    tick = probe.inputTick();
    verify(signal);
  }
  async function sample(signal: AbortSignal, keyword?: string) {
    verify(signal);
    const read = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    await native!.ready(read);
    verify(signal);
    const frame = await opts.capture(read, keyword);
    verify(signal);
    return frame;
  }
  function publish(frame: DesktopFrame) {
    last = frame;
    task.image = frame.data.image;
    task.at = frame.at;
    task.summary = frame.data.text.slice(0, 1200);
  }
  async function start() {
    if (
      closed ||
      bind.permissionMode !== 'full' ||
      !bind.vision ||
      !selection.actions ||
      !selection.visual ||
      !selection.screenshots ||
      !selection.grant.route ||
      selection.grant.route !== bind.route ||
      selection.sessionId !== bind.sessionId ||
      selection.ticket !== bind.ticket ||
      selection.expires < Date.now() ||
      !opts.writable() ||
      opts.layout() !== selection.layout
    )
      throw Error('需要本轮完全访问和桌面授权');
    const signal = step.signal;
    bar = opts.bar({ stop: () => stop(true), pause: () => pause(), resume: () => resume() });
    await bar.show();
    check(signal);
    const instance = await opts.open(life.signal);
    if (closed) {
      await instance.dispose();
      throw Error('已取消');
    }
    native = instance;
    void native.done.then(
      () => stop(true),
      () => stop(true),
    );
    // A final mouse movement just after clicking the grant may overlap first capture.
    // Drop that unpublished frame. No input is accepted until the first stable frame.
    const startup = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
    let first: DesktopFrame;
    for (;;) {
      await settle(startup);
      const before = tick;
      tick = undefined;
      await route(startup);
      first = await sample(startup);
      if (before === probe.inputTick() && !probe.held()) {
        tick = before;
        break;
      }
    }
    verify(signal);
    publish(first);
    starting = false;
    indicateGlow(opts.glow, signal, 'desktop');
    indicate(opts.pointer, signal, 'ready');
    log('已共享整个桌面');
    return reply(receipt('observed', '已获本轮桌面授权，请依据首张画面继续。'), first);
  }
  async function resume(replacement?: Selection) {
    if (closed || !paused || resuming || replacement || holds) return;
    resuming = true;
    try {
      const { signal } = (step = new AbortController());
      // 暂停期间回应过提问时，主窗还露着。
      collapse();
      while (busy) await delay(25, undefined, { signal });
      await settle(signal);
      await route(signal);
      task.paused = false;
      bar?.pause(false);
      indicateGlow(opts.glow, signal, 'desktop');
      indicate(opts.pointer, signal, 'ready');
      log('已继续，重新观察桌面');
      paused.resolve();
      paused = undefined;
    } catch {
      stop(true);
    } finally {
      resuming = false;
    }
  }
  function reveal() {
    if (closed || !holds) return;
    revealed = true;
    bar?.reveal(true);
  }
  function suspend(bubble: boolean) {
    if (holds++) return;
    held = Promise.withResolvers<void>();
    tick = undefined;
    resetGame();
    clear();
    // 主窗此前自动收起；不走气泡时需要露出来让用户回应。
    if (!bubble) reveal();
  }
  function collapse() {
    if (!revealed) return;
    revealed = false;
    bar?.reveal(false);
  }
  // 不走 resume()：等不到输入空闲只转为暂停，不取消本轮。
  async function unsuspend() {
    if (!holds || --holds) return;
    const done = held;
    held = undefined;
    try {
      if (closed || paused) return;
      collapse();
      const { signal } = step;
      await settle(AbortSignal.any([signal, AbortSignal.timeout(45000)]));
      await route(signal);
    } catch {
      if (!closed && !paused) pause('等待本机输入结束超时');
    } finally {
      done?.resolve();
    }
  }
  async function waitForChange(signal: AbortSignal, ms: number) {
    const before = last,
      until = Date.now() + ms;
    for (;;) {
      await delay(Math.min(320, Math.max(0, until - Date.now())), undefined, { signal });
      const frame = await sample(signal);
      if (
        !before ||
        frame.foreground !== before.foreground ||
        Date.now() >= until ||
        !(await stillMatches(before, frame))
      )
        return frame;
    }
  }
  // Focus changes invalidate key targets. Pointer actions may legitimately activate another app.
  function recipient(frame: DesktopFrame, point?: Point) {
    if (point) return probe.atPoint(point.x, point.y);
    const focus = probe.activeInput();
    if (focus?.target.id === frame.foreground && focus.focused === frame.focus) return focus.target;
    return;
  }
  async function act(action: DesktopAct, signal: AbortSignal) {
    const before = last;
    last = undefined;
    let sent = false,
      uncertain = false;
    const refresh = async (text: string, frame?: DesktopFrame) => {
      const next = frame ?? (await sample(signal));
      verify(signal);
      publish(next);
      return reply(receipt(sent ? 'responded' : 'not-sent', text), next);
    };
    try {
      if (!before || action.observationId !== before.data.id)
        return await refresh('已更新桌面，请使用最新画面。');
      const point = desktopPoint(before, action.x, action.y);
      const end = desktopPoint(before, action.endX, action.endY);
      const ref = action.ref ? before.windows[Number(action.ref.slice(1)) - 1] : undefined;
      const current = await sample(signal);
      if (action.action === 'invoke') {
        if (!ref || !current.windows.some((w) => sameWindow(w, ref)))
          return await refresh('窗口引用已失效，请查看当前窗口列表。', current);
        await route(signal);
        uncertain = true;
        sent = probe.activate(ref);
        uncertain = false;
        // Windows task switching can emit an input timestamp of its own.
        tick = probe.inputTick();
        for (let i = 0; i < 12 && probe.foregroundId() !== ref.id; i++)
          await delay(50, undefined, { signal });
        sent = probe.foregroundId() === ref.id;
        log('切换窗口并重新观察');
      } else {
        const pixel = point ? { x: action.x!, y: action.y! } : undefined;
        if (
          before.foreground !== current.foreground ||
          (!point && before.focus !== current.focus) ||
          !(await stillMatches(before, current, pixel)) ||
          (end && !(await stillMatches(before, current, { x: action.endX!, y: action.endY! })))
        )
          return await refresh('画面或焦点已变化，未派发旧动作。', current);
        const target = recipient(current, point);
        const endTarget = end && probe.atPoint(end.x, end.y);
        if (
          !target ||
          (end && (!endTarget || endTarget.game)) ||
          [pixel, end && { x: action.endX!, y: action.endY! }].some(
            (p) => p && [before, current].some((f) => isMasked(f, p)),
          )
        )
          return await refresh('该位置或焦点暂不可操作，请切到目标应用。', current);
        await route(signal);
        const beforeInput = () => {
          verify(signal);
          if (
            Date.now() - current.at > 2000 ||
            probe.foregroundId() !== current.foreground ||
            !sameWindow(target, recipient(current, point)) ||
            (end && !sameWindow(endTarget, probe.atPoint(end.x, end.y)))
          )
            throw Error('目标已变化');
          uncertain = true;
        };
        if (target.game) {
          if (!sameWindow(target, probe.activeInput()?.target))
            return await refresh('请先用 invoke 切到游戏窗口。', current);
          const gameAction = { ...action };
          if (gameAction.button === 'left') delete gameAction.button;
          if (gameAction.count === 1) delete gameAction.count;
          const parsed = computerSchemas.ComputerAct.safeParse(gameAction);
          if (!parsed.success || !['click', 'pressKey', 'mouseMove'].includes(action.action))
            return await refresh('游戏助手支持单击、移动和单键。', current);
          const plan = visualPlan({ ...parsed.data, observationId: current.data.id }, current);
          if (!game || !sameWindow(game.target, target)) {
            resetGame();
            if (!(await opts.verifyGame(target)))
              return await refresh('游戏签名无法确认。', current);
            verify(signal);
            probe.guard(target, point);
            log('等待 Windows 授权游戏输入');
            authorizing = true;
            const abort = new AbortController();
            try {
              const broker = await opts.openGame(target, AbortSignal.any([signal, abort.signal]));
              check(signal);
              game = { target, broker, abort };
              await settle(signal);
            } catch {
              abort.abort();
              stop(true);
              return reply(receipt('not-sent', '未取得 Windows 游戏输入权限。'));
            } finally {
              authorizing = false;
            }
            return await refresh('游戏输入已就绪，原动作未执行。请根据新画面继续。');
          }
          try {
            const { broker } = game;
            probe.guard(target, point);
            const approved = tick!;
            if ((await broker.prepare(plan, approved)) !== approved) throw Error('游戏输入已变更');
            await broker.commit(() => {
              probe.guard(target, point);
              beforeInput();
            });
            sent = true;
          } catch (error) {
            resetGame();
            if (uncertain || signal.aborted) throw error;
            return await refresh('游戏输入已断开，尚未派发。下次游戏输入将重新申请 Windows 授权。');
          }
        } else {
          const group = inputGroup(action, current);
          beforeInput();
          sent = opts.input(group);
        }
        uncertain = false;
        tick = probe.inputTick();
        if (sent && point)
          indicate(opts.pointer, signal, {
            point: end ?? point,
            gesture: gesture(action.action, action.lines, !!end),
          });
        log(sent ? '已派发 ' + action.action : '系统未接收输入');
      }
      await delay(260, undefined, { signal });
      return await refresh(
        sent ? '已派发，按新画面核对实际结果。' : '未能派发，请根据新图选择其他操作。',
      );
    } catch {
      if (uncertain) {
        stop(true);
        return reply(receipt('unknown', '输入可能部分执行，请人工核对。'));
      }
      if (sent) return reply(receipt('responded', '已派发，回读中断，请重新观察，不要重复提交。'));
      if (!signal.aborted) clear();
      return reply(receipt('not-sent', '未派发，请刷新桌面后重新定位。'));
    }
  }
  async function handle(call: Call, signal: AbortSignal) {
    await route(signal);
    const name = call.name;
    if (name === 'ComputerControl') {
      const { action } = desktopSchemas.ComputerControl.parse(call.input);
      if (action === 'release') {
        stop(false);
        return reply(receipt('observed', '已停止桌面共享。'));
      }
      if (action === 'assist') {
        pause('需要你接管');
        return reply(receipt('paused', '已请求接管。'));
      }
    }
    if (name === 'ComputerAct') return act(desktopSchemas.ComputerAct.parse(call.input), signal);
    const frame =
      name === 'ComputerWait'
        ? await waitForChange(
            signal,
            desktopSchemas.ComputerWait.parse(call.input).timeoutMs ?? 4000,
          )
        : await sample(
            signal,
            name === 'ComputerRead'
              ? desktopSchemas.ComputerRead.parse(call.input).keyword
              : undefined,
          );
    verify(signal);
    publish(frame);
    log('已观察桌面');
    return reply(receipt('observed', '已更新桌面画面与窗口列表。'), frame);
  }
  async function request(call: Exclude<ComputerHostRequest, Bind>) {
    if (closed || call.runId !== bind.runId) throw Error('授权已释放');
    if (call.kind === 'end') {
      stop(false);
      return reply(receipt('observed', '已结束'));
    }
    // 这几类通知先于 monitor()：回应时的鼠标移动不能先触发接管。
    if (call.kind === 'suspend' || call.kind === 'unsuspend' || call.kind === 'reveal') {
      if (call.kind === 'suspend') suspend(!!call.bubble);
      else if (call.kind === 'reveal') reveal();
      else await unsuspend();
      return reply(receipt('observed', '已更新'));
    }
    if (call.kind === 'busy' || call.kind === 'idle') {
      // 普通工具可能改变桌面，丢弃旧观察。整桌面没有空闲超时。
      if (call.kind === 'busy') clear();
      return reply(receipt('observed', '已更新'));
    }
    monitor();
    if (call.kind === 'gate') {
      while ((held || paused) && !closed) await (held ?? paused)!.promise;
      verify(step.signal);
      return reply(receipt('observed', '已就绪'));
    }
    if (
      call.kind !== 'tool' ||
      paused ||
      holds ||
      busy ||
      call.epoch !== epoch ||
      seen.has(call.executionId)
    )
      return reply(receipt('not-sent', '请求已失效，请重新观察。'));
    seen.add(call.executionId);
    busy = true;
    const { signal } = step;
    try {
      return await handle(call, signal);
    } catch {
      if (!signal.aborted) clear();
      return reply(receipt('not-sent', '无法完成这次观察或操作，请重新观察。'));
    } finally {
      busy = false;
    }
  }
  return {
    task,
    runId: bind.runId,
    /** 控制结束时触发，暂停不触发。 */
    ended: life.signal,
    start,
    stop,
    pause,
    resume,
    monitor,
    request,
    expired: () => false,
    closed: () => closed,
  };
}
