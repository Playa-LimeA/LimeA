import type { GameBroker } from './game-input.ts';
import { indicateGlow, type GlowFeedback } from './glow.ts';
import { gesture, indicate, type PointerFeedback } from './pointer.ts';
import {
  visualFrame,
  visualPlan,
  stillMatches,
  visualLifetime,
  type VisualConfirm,
} from './visual.ts';
import { setTimeout as delay } from 'node:timers/promises';
import {
  computerSchemas,
  receipt,
  type ComputerHostRequest,
  type ComputerReply,
  type ComputerView,
} from '../../shared/contracts/computer-use.ts';
import { observation, prepareAction, type Snapshot } from './observation.ts';
import type { WindowTarget, windowProbe } from './windows.ts';
import type { Native, NativeWindow } from './native.ts';

type Task = NonNullable<ComputerView['task']>;
type Bind = Extract<ComputerHostRequest, { kind: 'bind' }>;
type Call = Extract<ComputerHostRequest, { kind: 'tool' }>;
export type Selection = {
  target: WindowTarget;
  sessionId: string;
  ticket: string;
  actions: boolean;
  visual?: boolean;
  screenshots: boolean;
  expires: number;
  requestKey?: string;
  fingerprint?: string;
  pickerGrant?: string;
};
interface Options {
  openGame?(target: WindowTarget, signal: AbortSignal, continuous: boolean): Promise<GameBroker>;
  pointer?: PointerFeedback;
  glow?: GlowFeedback;
  stopShortcut: string;
  confirm?: VisualConfirm;
  probe: Pick<
    ReturnType<typeof windowProbe>,
    | 'verify'
    | 'foreground'
    | 'guard'
    | 'held'
    | 'idle'
    | 'inputTick'
    | 'scroll'
    | 'validateFrame'
    | 'pointer'
    | 'inspect'
    | 'list'
  >;
  open(signal: AbortSignal): Promise<Native>;
  ask(message: string, detail: string, signal: AbortSignal): Promise<boolean>;
  available(): boolean;
  writable(): boolean;
  sameRoute(): Promise<boolean>;
  invalidate(id: string, cancel: boolean): void;
}
export function createController(opts: Options, bind: Bind, selection: Selection) {
  const full = bind.permissionMode === 'full';
  let target = selection.target;
  const task: Task = {
    sessionId: bind.sessionId,
    label: target.label,
    paused: false,
    events: [],
    screenshots: selection.screenshots && bind.vision,
    actions: selection.actions,
    continuous: full && selection.actions,
    visual: !!selection.visual,
  };
  let broker: GameBroker | undefined;
  let activeForeground = false,
    confirming = false;
  let observedTick: number | undefined;
  let epoch = 1,
    closed = false,
    busy = false,
    paused: PromiseWithResolvers<void> | undefined,
    step = new AbortController();
  let native: Native | undefined, win: NativeWindow | undefined, last: Snapshot | undefined;
  let count = 0,
    dispatched = false,
    unchanged = 0,
    lastUse = Date.now(),
    disabled = false;
  const seen = new Set<string>();
  const life = new AbortController();
  // 挂起（等用户回应）与暂停相互独立；working 表示普通工具正在执行。
  let holds = 0,
    working = false,
    held: PromiseWithResolvers<void> | undefined;
  const log = (message: string) => {
    task.events.unshift(new Date().toLocaleTimeString() + '  ' + message);
    task.events.length = Math.min(task.events.length, 30);
  };
  const check = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (closed || !opts.available()) throw Error('电脑控制不可用');
    opts.probe.verify(target);
  };
  const clear = () => {
    last = undefined;
    delete task.image;
    delete task.at;
    delete task.summary;
    delete task.point;
  };
  function disableActions() {
    disabled = true;
    task.actions = false;
    task.continuous = false;
    indicateGlow(opts.glow, step.signal);
  }
  const reply = (result: ComputerReply['result'], snapshot?: Snapshot): ComputerReply => ({
    epoch,
    visual: !!task.visual,
    continuous: task.continuous,
    result,
    ...(snapshot ? { observation: snapshot.data } : {}),
  });
  function validateSelection(signal: AbortSignal) {
    check(signal);
    if (target.game && (!task.visual || !opts.openGame)) throw Error('游戏需要单独授权');
    if (task.actions && !opts.writable()) throw Error('紧急停止键不可用');
    if (task.visual && (!task.actions || !task.screenshots || (!task.continuous && !opts.confirm)))
      throw Error('前台键鼠需要图片模型和单独授权');
  }
  async function consent(signal: AbortSignal, choice?: Selection) {
    validateSelection(signal);
    // A full-access grant was already given on the picker for this exact model and selection.
    if (full && choice?.pickerGrant) {
      if (choice.pickerGrant !== bind.route) throw Error('已选择的模型发生变化');
      return;
    }
    const detail = [
      target.label + (target.game ? '\n仅游戏输入助手将申请 Windows 管理员权限。' : ''),
      bind.route,
      task.visual
        ? '将窗口截图发送给模型并使用真实键盘和鼠标。授权后请切到目标窗口。切走会暂停。禁止用于敏感信息、交易或登录。'
        : '读取控件文字' + (task.screenshots ? '和窗口截图' : '，不发送截图'),
      task.continuous
        ? '完全访问 · 本次授权后，模型将自行观察并连续' +
          (task.visual ? '点击、移动鼠标和按键。' : '操作控件，可能修改或自动保存内容。') +
          '本轮内不再逐步确认。你可随时按 ' +
          opts.stopShortcut +
          ' 停止。'
        : task.visual
          ? '每次点击、移动或按键前，按 Ctrl + Alt + Shift + F8 确认。'
          : task.actions
            ? bind.permissionMode === 'auto'
              ? '允许常规操作，其他操作逐项确认'
              : '操作前逐项确认'
            : '只读，不执行操作',
      '所选窗口内容会发送给以上模型服务商。模型回答可能复述内容并保存在对话中。应用可能自动保存或联网。仅本轮有效。',
      '本轮仍可使用当前权限档位下的文件、命令、搜索、插件、记忆、定时任务和子代理，画面内容会影响助手如何使用它们。',
    ].join('\n\n');
    if (!(await opts.ask('允许本轮电脑控制？', detail, signal))) throw Error('未授权');
    validateSelection(signal);
  }
  async function armInput(signal: AbortSignal) {
    check(signal);
    broker = undefined;
    if (!task.visual && !task.continuous) return;
    if (target.game) {
      broker = await opts.openGame!(target, signal, task.continuous);
      check(signal);
    }
    if (task.visual) {
      log('请在 45 秒内手动切到目标窗口');
      task.waitingForWindow = true;
    }
    const end = Date.now() + 45000;
    while (
      (task.visual && !opts.probe.foreground(target)) ||
      !opts.probe.idle() ||
      opts.probe.held()
    ) {
      check(signal);
      if (Date.now() >= end) throw Error('等待目标就绪超时');
      await delay(125, undefined, { signal });
    }
    validateSelection(signal);
    if (task.visual) {
      opts.probe.guard(target);
      activeForeground = true;
      delete task.waitingForWindow;
    }
    observedTick = opts.probe.inputTick();
  }
  async function start() {
    const { signal } = step;
    await consent(signal, selection);
    const instance = await opts.open(signal);
    if (signal.aborted) {
      await instance.dispose();
      throw Error('已取消');
    }
    native = instance;
    void native.done.then(
      () => stop(true),
      () => stop(true),
    );
    win = await native.bind(target.exe, String(target.id), signal);
    check(signal);
    // Windows providers can populate focus and selection asynchronously on first access.
    if (!task.visual) {
      await win.read(signal);
      await delay(300, undefined, { signal });
    }
    await armInput(signal);
    check(signal);
    if (task.actions) indicateGlow(opts.glow, signal, target);
    log(task.continuous ? '已授权本轮连续操作' : '已授权所选窗口');
    return reply(
      receipt(
        'observed',
        task.visual ? '已授权，请先获取所选窗口截图。' : '已授权，请先读取窗口。',
      ),
    );
  }
  function stop(cancel: boolean) {
    if (closed) return;
    closed = true;
    epoch++;
    step.abort();
    paused?.resolve();
    held?.resolve();
    life.abort();
    clear();
    opts.invalidate(bind.runId, cancel);
    if (native) void native.dispose().catch(() => {});
  }
  let resuming = false;
  // ambient：窗口隐藏、最小化等旁路事件，用户正在回应时不算接管。
  function pause(reason = '用户已接管', ambient = false) {
    if (closed || (ambient && holds) || (paused && !resuming)) return;
    // Another takeover during a pending resume must invalidate the pending grant too.
    if (resuming || !win || dispatched) {
      stop(true);
      return;
    }
    epoch++;
    activeForeground = false;
    observedTick = undefined;
    delete task.waitingForWindow;
    step.abort();
    clear();
    paused = Promise.withResolvers<void>();
    task.paused = true;
    lastUse = Date.now();
    log(reason);
    opts.invalidate(bind.runId, false);
  }
  async function resume(replacement?: Selection) {
    if (!paused || closed || resuming || busy || holds) return;
    resuming = true;
    try {
      step = new AbortController();
      if (replacement) {
        if (replacement.sessionId !== bind.sessionId) throw Error('会话已改变');
        target = replacement.target;
        task.label = target.label;
        task.actions = !disabled && replacement.actions;
        task.screenshots = bind.vision && replacement.screenshots;
        task.visual = !!replacement.visual;
        task.continuous = full && task.actions;
        unchanged = 0;
      }
      if (!(await opts.sameRoute())) throw Error('模型已改变');
      if (!full || replacement) await consent(step.signal, replacement);
      else validateSelection(step.signal);
      if (replacement) win = await native!.bind(target.exe, String(target.id), step.signal);
      await native!.ready(step.signal);
      await armInput(step.signal);
      check(step.signal);
      task.paused = false;
      lastUse = Date.now();
      if (task.actions) indicateGlow(opts.glow, step.signal, target);
      log('已恢复，请重新观察');
      paused.resolve();
      paused = undefined;
    } catch {
      stop(true);
    } finally {
      resuming = false;
    }
  }
  function suspend() {
    if (holds++) return;
    held = Promise.withResolvers<void>();
    activeForeground = false;
    observedTick = undefined;
    clear();
  }
  // 不走 resume()：回应之后无需重新确认，等不到空闲只转为暂停，不取消本轮。
  async function unsuspend() {
    if (!holds || --holds) return;
    const done = held;
    held = undefined;
    lastUse = Date.now();
    try {
      if (closed || paused) return;
      const { signal } = step;
      if (!opts.available()) return pause('主窗口不可见');
      if (task.visual || task.continuous) {
        const end = Date.now() + 45000;
        while (
          (task.visual && !opts.probe.foreground(target)) ||
          !opts.probe.idle() ||
          opts.probe.held()
        ) {
          if (Date.now() >= end) return pause('等待目标就绪超时');
          await delay(125, undefined, { signal });
          if (closed || paused || holds) return;
        }
      }
      if (!(await opts.sameRoute())) return stop(true);
      if (closed || paused || holds) return;
      opts.probe.verify(target);
      if (task.visual) activeForeground = true;
      if (task.visual || task.continuous) observedTick = opts.probe.inputTick();
    } catch {
      if (!closed && !paused) stop(true);
    } finally {
      done?.resolve();
    }
  }
  // Discard input that predates the grant, never input that arrived during observation.
  function checkInput() {
    if (
      observedTick === undefined ||
      observedTick !== opts.probe.inputTick() ||
      opts.probe.held()
    ) {
      pause('检测到本机输入，已暂停');
      throw Error('用户接管');
    }
  }
  async function sample(
    signal: AbortSignal,
    screen = false,
    filters?: Parameters<typeof observation>[2],
  ) {
    check(signal);
    if (task.continuous) checkInput();
    const readSignal = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
    await native!.ready(readSignal);
    check(signal);
    const state = await win!.read(readSignal);
    check(signal);
    if (screen) {
      const initial = await observation(state);
      if (initial.incomplete || !initial.all.length || !task.screenshots)
        throw Error('无法安全取得画面');
    }
    const frame = screen ? await win!.screenshot(readSignal) : undefined;
    if (frame) {
      check(signal);
      const after = await win!.read(readSignal);
      if (after.tree !== state.tree || after.windowId !== state.windowId)
        throw Error('截图时界面已变更');
    }
    const snap = await observation(state, frame, filters);
    check(signal);
    if (task.continuous) checkInput();
    return snap;
  }
  function show(s: Snapshot) {
    clear();
    last = s;
    task.at = s.at;
    if (task.continuous) checkInput();
    else if (task.visual) observedTick = opts.probe.inputTick();
    task.summary = s.data.text.slice(0, 1200);
    if (s.data.image) task.image = s.data.image;
  }
  function monitor() {
    if (closed || paused || holds || observedTick === undefined) return;
    if (activeForeground && !opts.probe.foreground(target)) pause('目标窗口失焦，已暂停');
    else if (
      !confirming &&
      !dispatched &&
      (observedTick !== opts.probe.inputTick() || opts.probe.held())
    )
      pause('检测到本机输入，已暂停');
  }
  async function capture(signal: AbortSignal, expected = observedTick) {
    check(signal);
    if (!activeForeground || !task.screenshots || !opts.probe.foreground(target))
      throw Error('窗口未在前台');
    const tick = opts.probe.inputTick();
    if (tick !== expected || opts.probe.held()) {
      pause('检测到本机输入，已暂停');
      throw Error('用户接管');
    }
    const readSignal = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    await native!.ready(readSignal);
    const frame = await visualFrame(win!, target, opts.probe, readSignal);
    check(signal);
    opts.probe.guard(target);
    if (tick !== opts.probe.inputTick() || opts.probe.held()) {
      pause('检测到本机输入，已暂停');
      throw Error('检测到其他输入');
    }
    return frame;
  }
  async function foregroundAct(
    input: ReturnType<typeof computerSchemas.ComputerAct.parse>,
    snap: Snapshot,
    signal: AbortSignal,
  ) {
    if (
      task.continuous &&
      input.observationId === snap.data.id &&
      Date.now() - snap.at > visualLifetime
    ) {
      const current = await capture(signal);
      show(current);
      return reply(receipt('not-sent', '原画面已过期。以这张新截图重新定位。'), current);
    }
    const plan = visualPlan(input, snap);
    const pixel =
      input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : undefined;
    try {
      opts.probe.guard(target, plan.point);
      checkInput();
      const game = broker;
      if (!!target.game !== !!game) throw Error('授权已过期');
      let approval: number;
      if (task.continuous) {
        // A previous system input might still be within the native driver's quiet interval.
        // Never accept a new user-input timestamp as permission for a pending action.
        approval = observedTick!;
        if (!opts.probe.idle()) {
          await delay(300, undefined, { signal });
          checkInput();
        }
      } else {
        if (!opts.confirm) throw Error('无法逐步确认');
        log('等待确认 ' + plan.description);
        confirming = true;
        approval = await opts.confirm(
          plan.description,
          plan.point,
          target,
          signal,
          game ? () => game.prepare(plan) : undefined,
        );
        await delay(750, undefined, { signal });
      }
      const current = await capture(signal, approval);
      const matches = await stillMatches(snap, current, pixel);
      check(signal);
      if (!(await opts.sameRoute())) {
        stop(true);
        throw Error('模型已变更');
      }
      check(signal);
      if (!matches || Date.now() - snap.at > visualLifetime) {
        if (!task.continuous) throw Error('目标画面已变更');
        show(current);
        log('画面变化，已跳过旧动作');
        return reply(receipt('not-sent', '画面已变化。请先核对这张新截图再决定下一步。'), current);
      }
      // In continuous mode arm only after pixel checks, and bind PREPARE to the original input.
      if (task.continuous && game) {
        checkInput();
        if ((await game.prepare(plan, approval)) !== approval) throw Error('检测到用户输入');
      }
      const beforeInput = () => {
        check(signal);
        opts.probe.guard(target, plan.point);
        if (
          !activeForeground ||
          !opts.writable() ||
          opts.probe.held() ||
          !opts.probe.idle() ||
          opts.probe.inputTick() !== approval ||
          Date.now() - snap.at > visualLifetime ||
          Date.now() - current.at > 1800
        )
          throw Error('授权或画面已过期');
        count++;
        dispatched = true;
      };
      if (game) {
        await game.commit(beforeInput);
      } else await win!.system(plan.method, plan.args, signal, beforeInput);
      const afterInput = opts.probe.inputTick();
      if (task.continuous) observedTick = afterInput;
      await delay(400, undefined, { signal });
      const after = await capture(signal, afterInput);
      unchanged = after.signature === current.signature ? unchanged + 1 : 0;
      show(after);
      if (plan.point)
        indicate(opts.pointer, signal, {
          gesture: gesture(plan.method),
          point: plan.point,
          windowId: target.id,
        });
      log('已派发 ' + plan.description + ' 并重新截图');
      if (!full && unchanged >= 2) {
        disableActions();
        log('画面连续未变，请人工核对');
      }
      return reply(
        receipt(
          'responded',
          unchanged >= 2
            ? '画面连续未变。请核对进展，勿盲目重复操作。'
            : '已派发单次前台操作。请核对最新画面，不自动重复。',
        ),
        after,
      );
    } catch {
      if (dispatched) {
        stop(true);
        return reply(receipt('unknown', '前台操作结果未知，请人工核对。'));
      }
      if (!signal.aborted)
        pause(
          task.continuous ? '输入干预或目标变化，已暂停' : '确认超时、输入干预或目标变化，已暂停',
        );
      return reply(receipt('not-sent', '未派发，请用户核对并恢复控制。'));
    } finally {
      confirming = false;
      dispatched = false;
    }
  }
  async function act(call: Call, signal: AbortSignal) {
    const input = computerSchemas.ComputerAct.parse(call.input);
    const snap = last;
    last = undefined;
    if (disabled || !task.actions || !opts.writable() || !snap || (!full && count >= 50))
      return reply(receipt('not-sent', '当前不可操作。请核对授权并重新读取。'));
    if (task.visual) return foregroundAct(input, snap, signal);
    if (input.action === 'mouseMove') throw Error('需要前台键鼠授权');
    const plan = prepareAction(input, snap);
    if (!full && (bind.permissionMode !== 'auto' || !plan.automatic)) {
      log('等待用户确认');
      if (
        !(await opts.ask(
          '允许这一步操作？',
          target.label + '\n\n' + plan.description + '\n\n仅批准本次操作。请核对对象和内容。',
          signal,
        ))
      ) {
        signal.throwIfAborted();
        disableActions();
        log('已拒绝，本轮改为只读');
        return reply(receipt('not-sent', '用户拒绝，本轮禁止继续操作。'));
      }
    }
    if (!full) await delay(750, undefined, { signal });
    const fresh = await sample(signal, Boolean(snap.data.image));
    if (fresh.signature !== snap.signature || Date.now() - snap.at > 60000) {
      if (full) {
        show(fresh);
        return reply(receipt('not-sent', '窗口已变化，本次未执行。请按最新观察重新判断。'), fresh);
      }
      return reply(receipt('not-sent', '窗口内容已变化，必须重新观察。'));
    }
    if (!(await opts.sameRoute())) {
      stop(true);
      throw Error('模型已更改');
    }
    if (!opts.probe.idle()) {
      pause('检测到本机输入，已暂停');
      return reply(receipt('paused', '用户接管，恢复后重新读取。'));
    }
    if ((input.action === 'click' || input.action === 'scroll') && fresh.bounds)
      opts.probe.validateFrame(target, fresh.bounds);
    if ('snapshotId' in plan.args) plan.args.snapshotId = fresh.snapshotId;
    check(signal);
    if (!opts.writable()) throw Error('停止快捷键不可用');
    if (full) checkInput();
    // The scroll adapter only throws before or on a rejected PostMessageW. No async gap.
    if (input.action === 'scroll') {
      opts.probe.scroll(
        target,
        fresh.bounds!.x + Number(plan.args.x),
        fresh.bounds!.y + Number(plan.args.y),
        input.lines!,
      );
    }
    if (input.x !== undefined && input.y !== undefined) task.point = { x: input.x, y: input.y };
    count++;
    dispatched = true;
    log('执行 ' + input.action);
    try {
      if (input.action !== 'scroll') await win!.act(input.action, plan.args, signal);
      await delay(300, undefined, { signal });
      const after = await sample(signal);
      if (
        input.action === 'setValue' &&
        !after.all.some(
          (e) => e.id === snap.shown.find((v) => v.ref === input.ref)?.id && e.value === input.text,
        )
      )
        throw Error('回读不一致');
      unchanged = after.controlSignature === fresh.controlSignature ? unchanged + 1 : 0;
      show(after);
      if (snap.data.image && input.x !== undefined && input.y !== undefined) {
        task.image = snap.data.image;
        task.at = snap.at;
        task.point = { x: input.x, y: input.y };
      }
      if ((input.action === 'click' || input.action === 'scroll') && fresh.bounds)
        indicate(opts.pointer, signal, {
          gesture: gesture(input.action, input.lines),
          point: {
            x: fresh.bounds.x + Number(plan.args.x),
            y: fresh.bounds.y + Number(plan.args.y),
          },
          windowId: target.id,
        });
      log('已派发并回读窗口');
      if (full)
        return reply(
          receipt(
            'responded',
            unchanged >= 2
              ? '控件连续未变，请核对进展。勿盲目重复操作。'
              : '已派发，请核对最新控件内容，不代表业务成功。',
          ),
          after,
        );
      if (plan.review || unchanged >= 2) {
        disableActions();
        log('请人工核对操作结果');
      }
      return reply(
        receipt(
          plan.review ? 'review' : 'responded',
          plan.review
            ? '操作已派发，业务结果待人工核对，不得再次提交。'
            : '已派发，请核对最新控件内容，不代表业务成功。',
        ),
        after,
      );
    } catch {
      stop(true);
      return reply(receipt('unknown', '操作结果未知，请人工核对，不得重试。'));
    } finally {
      dispatched = false;
    }
  }
  async function handle(call: Call, signal: AbortSignal) {
    check(signal);
    if (call.name === 'ComputerControl') {
      const { action } = computerSchemas.ComputerControl.parse(call.input);
      if (action === 'assist' || action === 'switch') {
        pause(action === 'switch' ? '请重新选择窗口' : '需要用户接管');
        return reply(receipt('paused', '已请求用户接管。切换目标需重新授权。'));
      }
      if (action === 'release') {
        stop(false);
        return reply(receipt('observed', '已释放电脑控制。'));
      }
      return reply(
        receipt(
          'observed',
          '已授权读取，截图 ' + String(task.screenshots) + '，操作 ' + String(task.actions),
        ),
      );
    }
    if (call.name === 'ComputerAct') return act(call, signal);
    if (task.visual) {
      if (call.name === 'ComputerWait') return reply(receipt('not-sent', '纯视觉请重新截图核对。'));
      const frame = await capture(signal);
      show(frame);
      log('已采集单窗口画面');
      return reply(receipt('observed', '前台纯视觉模式，使用本次截图像素坐标。'), frame);
    }
    const previous = last;
    last = undefined;
    let snap: Snapshot;
    if (call.name === 'ComputerWait') {
      const {
        condition,
        keyword,
        timeoutMs = 4000,
      } = computerSchemas.ComputerWait.parse(call.input);
      const until = Date.now() + timeoutMs;
      const matches = (s: Snapshot | undefined) =>
        s?.all
          .filter((e) => (e.name + ' ' + e.value).includes(keyword))
          .map((e) => e.name + e.value)
          .join('\n') ?? '';
      for (;;) {
        snap = await sample(signal);
        const value = matches(snap);
        if (
          condition === 'appears'
            ? !!value
            : condition === 'disappears'
              ? !value && !snap.incomplete
              : previous && matches(previous) !== value
        )
          break;
        if (Date.now() >= until) {
          show(snap);
          return reply(receipt('observed', '等待超时，未确认条件。'), snap);
        }
        await delay(350, undefined, { signal });
      }
    } else {
      if (call.name === 'ComputerScreenshot' && !task.screenshots)
        return reply(receipt('not-sent', '截图未获授权或模型不支持。'));
      snap = await sample(
        signal,
        call.name === 'ComputerScreenshot',
        call.name === 'ComputerRead' ? computerSchemas.ComputerRead.parse(call.input) : {},
      );
    }
    show(snap);
    log(snap.data.image ? '已获取单窗口画面' : '已读取 ' + snap.shown.length + ' 个控件');
    return reply(receipt('observed', '已取得本轮观察。'), snap);
  }
  async function request(call: Exclude<ComputerHostRequest, Bind>) {
    if (call.runId !== bind.runId || closed) throw Error('授权已释放');
    if (call.kind === 'end') {
      stop(false);
      return reply(receipt('observed', '已结束'));
    }
    // 这几类通知先于 monitor()：回应时的鼠标移动不能先触发接管。
    if (call.kind === 'suspend' || call.kind === 'unsuspend' || call.kind === 'reveal') {
      // 单窗口的主窗由宿主带到前台，这里只确认状态。
      if (call.kind === 'suspend') suspend();
      else if (call.kind === 'unsuspend') await unsuspend();
      return reply(receipt('observed', '已更新'));
    }
    if (call.kind === 'busy' || call.kind === 'idle') {
      working = call.kind === 'busy';
      lastUse = Date.now();
      // 普通工具可能改变界面，丢弃旧观察。
      if (working) clear();
      return reply(receipt('observed', '已更新'));
    }
    monitor();
    if (call.kind === 'gate') {
      while (held && !closed) await held.promise;
      if (paused) await paused.promise;
      check(step.signal);
      return reply(receipt('observed', '已就绪'));
    }
    if (
      call.kind !== 'tool' ||
      call.epoch !== epoch ||
      busy ||
      paused ||
      holds ||
      seen.has(call.executionId)
    )
      return reply(receipt('not-sent', '请求失效，请重新读取。'));
    seen.add(call.executionId);
    busy = true;
    lastUse = Date.now();
    const signal = step.signal;
    try {
      return await handle(call, signal);
    } catch {
      if (!signal.aborted && task.visual) pause('观察失败或目标发生变化，请接管');
      if (!signal.aborted) {
        try {
          check(signal);
        } catch {
          stop(true);
        }
        log('无法核实对象或界面，请接管');
        clear();
        if (call.name === 'ComputerAct') {
          disableActions();
        }
      }
      return reply(
        receipt('not-sent', '操作未执行。观察失效、目标受保护或操作不受支持，请用户核对。'),
      );
    } finally {
      busy = false;
    }
  }
  return {
    task,
    /** 控制结束时触发，暂停不触发。 */
    ended: life.signal,
    start,
    stop,
    pause,
    resume,
    request,
    runId: bind.runId,
    monitor,
    expired: () => !holds && !working && Date.now() - lastUse > 300000,
    closed: () => closed,
  };
}
