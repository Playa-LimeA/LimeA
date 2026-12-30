import { app, dialog, globalShortcut, powerMonitor, type BrowserWindow } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { sessionIdForRequest } from '../../application/conversations/request-session-id.ts';
import { createDesktopController, type DesktopSelection } from './desktop-controller.ts';
import { desktopCapture } from './desktop-frame.ts';
import { desktopInput } from './desktop-input.ts';
import { createPointerIndicator } from './pointer-window.ts';
import { displayLayout, desktopBar } from './desktop-bar.ts';
import {
  computerModelRoute,
  resolveEffectiveModelInfo,
} from '../../integrations/models/effective-model.ts';
import type { ChatModelConnection } from '../../application/conversations/chat-service.ts';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { release } from 'node:os';
import {
  desktopRequest,
  computerStartMode,
  canSelectComputerWindow,
  shortcuts,
  type ComputerHostRequest,
  type ComputerPreferences,
  type ComputerView,
  receipt,
} from '../../shared/contracts/computer-use.ts';
import { createControlGlow } from './glow-window.ts';
import type { ControlAppearance } from './glow.ts';
import type { ComputerStore } from '../../application/ports/computer-store.ts';
import type { StartChatRunInput } from '../../shared/contracts/chat.ts';
import { verifyCandidate, openGame } from './game-input.ts';
import { askBubble } from './ask-bubble.ts';
import { bubbleDeps } from './ask-bubble-window.ts';
import { visualConfirmation } from './visual-confirm.ts';
import { createController, type Selection } from './controller.ts';
import { windowProbe, type WindowTarget } from './windows.ts';
import { openNative, clearComputerCache } from './native.ts';

interface Options {
  appearance: ControlAppearance;
  parent(): BrowserWindow | undefined;
  connection(): Promise<ChatModelConnection>;
  invalidate(id: string, cancel: boolean): void;
  pending: ComputerStore['pendingComputerAction'];
  resolve: ComputerStore['resolveComputerAction'];
}
const fingerprint = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
export function createComputerHost(options: Options) {
  const cache = join(app.getPath('userData'), 'computer-runtime');
  const draining = new Set<Promise<void>>();
  const shutdown = new AbortController();
  const supported =
    process.platform === 'win32' &&
    process.arch === 'x64' &&
    Number(release().split('.')[2]) >= 22000;
  const cleaned = supported
    ? clearComputerCache(cache).then(
        () => true,
        () => false,
      )
    : Promise.resolve(false);
  const root = join(
    app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'),
    'computer-use',
    'win-x64',
  );
  const gameRoot = join(root, '..', '..', 'game-input', 'win-x64');
  const dir = join(app.getPath('userData'), 'settings'),
    file = join(dir, 'computer.json');
  let prefs: ComputerPreferences = {
    confirmBeforeControl: true,
    allowWindowSelection: false,
    enabled: false,
    actions: false,
    screenshots: false,
    shortcut: shortcuts[0],
  };
  try {
    const value = desktopRequest.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (value.kind === 'settings') {
      const { kind: _kind, ...stored } = value;
      prefs = stored;
    }
  } catch {
    /* Disabled on first use or malformed settings. */
  }
  async function open(signal: AbortSignal) {
    if (!(await cleaned)) throw Error('组件目录不可用');
    const done = Promise.withResolvers<void>();
    draining.add(done.promise);
    const finish = () => {
      draining.delete(done.promise);
      done.resolve();
    };
    try {
      const native = await openNative(root, AbortSignal.any([signal, shutdown.signal]), cache);
      return { ...native, dispose: () => native.dispose().finally(finish) };
    } catch (error) {
      finish();
      throw error;
    }
  }
  let probe: ReturnType<typeof windowProbe> | undefined;
  const api = () => (probe ??= windowProbe());
  const choices = new Map<string, { target: WindowTarget; fingerprint: string; route: string }>();
  type Choice = Selection | DesktopSelection;
  let offer:
    | {
        id: string;
        fingerprint: string;
        route: string;
        layout: string;
        displays: number;
        shortcut: ComputerPreferences['shortcut'];
      }
    | undefined;
  let theme = options.appearance.colorScheme;
  const glow = createControlGlow(options.appearance, api);
  const pointer = createPointerIndicator(theme, api);
  let indicator: ReturnType<typeof desktopBar> | undefined;
  let selected: Choice | undefined,
    controller:
      ReturnType<typeof createController> | ReturnType<typeof createDesktopController> | undefined;
  let health = supported ? '尚未检测' : '需要 Windows 11 x64',
    registered: string | undefined,
    message = '',
    pending = false,
    lastPoll = 0,
    checking = false;
  const available = () =>
    Boolean(
      supported &&
      prefs.enabled &&
      options.parent()?.isVisible() &&
      !options.parent()?.isMinimized(),
    );
  const writable = () => !!registered && globalShortcut.isRegistered(registered);
  const gestures = new Map<string, { sessionId: string; fingerprint: string; expires: number }>();
  let epoch = 0;
  let viewedSession: string | undefined;
  let preparing: { sessionId: string } | undefined;
  let notice: { sessionId: string; text: string } | undefined;
  function invalidateSends() {
    epoch++;
    gestures.clear();
    selected = undefined;
    offer = undefined;
    choices.clear();
    preparing = undefined;
    notice = undefined;
  }
  function desktopSelection(
    sessionId: string,
    grant: DesktopSelection['grant'],
    model: string,
    layout: string,
    ticket: string = randomUUID(),
  ): DesktopSelection {
    return {
      desktop: true,
      layout,
      grant,
      fingerprint: model,
      sessionId,
      ticket,
      expires: Date.now() + 300000,
      visual: true,
      screenshots: true,
      actions: true,
    };
  }
  let prompt:
    | {
        id: string;
        sessionId: string;
        runId: string;
        vision: boolean;
        full: boolean;
        expires: number;
        choose: (s: Choice | undefined) => void;
      }
    | undefined;
  function decline() {
    const old = prompt;
    if (!old) return;
    prompt = undefined;
    offer = undefined;
    choices.clear();
    old.choose(undefined);
  }
  const stop = () => {
    decline();
    invalidateSends();
    controller?.stop(true);
  };
  function shortcut() {
    if (registered) globalShortcut.unregister(registered);
    registered = undefined;
    if (supported && prefs.enabled) {
      try {
        if (globalShortcut.register(prefs.shortcut, stop)) registered = prefs.shortcut;
      } catch {
        /* Read-only until a shortcut is available. */
      }
    }
  }
  // Resolve conflicts before the user grants access, including the first run with control disabled.
  function desktopShortcut() {
    if (writable()) return prefs.shortcut;
    for (const key of new Set([prefs.shortcut, ...shortcuts])) {
      try {
        if (globalShortcut.register(key, stop)) {
          globalShortcut.unregister(key);
          return key;
        }
      } catch {
        /* An unavailable key does not prevent trying another configured shortcut. */
      }
    }
    return prefs.shortcut;
  }
  shortcut();
  function attach(window: BrowserWindow) {
    window.on('hide', () => {
      invalidateSends();
      decline();
      if (!controller?.task.desktop) controller?.pause('主窗口已隐藏', true);
    });
    window.on('minimize', () => {
      invalidateSends();
      decline();
      if (!controller?.task.desktop) controller?.pause('主窗口已最小化', true);
    });
    window.on('closed', stop);
    window.webContents.on('render-process-gone', stop);
    window.webContents.on('did-start-loading', stop);
  }
  const timer = setInterval(() => {
    for (const [key, gesture] of gestures) if (gesture.expires < Date.now()) gestures.delete(key);
    if (prompt && (prompt.expires < Date.now() || Date.now() - lastPoll > 15000)) decline();
    if (selected && selected.expires < Date.now()) selected = undefined;
    if (!controller || controller.closed()) return;
    if (!controller.task.desktop && (controller.expired() || Date.now() - lastPoll > 15000)) {
      stop();
      return;
    }
    try {
      if (!controller.task.desktop && !available()) controller.pause('主窗口不可见', true);
      else controller.monitor();
      pointer.monitor();
    } catch {
      stop();
    }
    glow.monitor();
  }, 1000);
  powerMonitor.on('lock-screen', stop);
  powerMonitor.on('suspend', stop);
  const ask = async (message: string, detail: string, signal: AbortSignal) => {
    const parent = options.parent();
    if (!parent || !available()) return false;
    const { response } = await dialog.showMessageBox(parent, {
      type: 'question',
      title: 'LimeA · 电脑控制',
      message,
      detail,
      buttons: ['取消', '允许'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal,
    });
    return response === 1 && !signal.aborted;
  };
  // 同一时刻最多一个提问气泡（工具串行执行）。
  let bubble: AbortController | undefined;
  function revealMain() {
    const parent = options.parent();
    if (!parent || parent.isDestroyed()) return;
    if (parent.isMinimized()) parent.restore();
    parent.show();
    parent.focus();
  }
  async function reveal(runId: string) {
    if (!controller || controller.runId !== runId || controller.ended.aborted) return;
    // 整桌面由控制器记录是否露出，回应后据此收起。
    if (controller.task.desktop) await controller.request({ kind: 'reveal', runId });
    else revealMain();
  }
  async function askUser(req: Extract<ComputerHostRequest, { kind: 'prompt' }>) {
    const current = controller;
    if (!current || current.runId !== req.runId || current.ended.aborted) throw Error('无活动任务');
    bubble?.abort();
    const own = (bubble = new AbortController());
    const outcome = await askBubble(
      bubbleDeps(theme, options.parent() ?? null),
      req.questions,
      AbortSignal.any([own.signal, current.ended]),
    );
    if (bubble === own) bubble = undefined;
    if (outcome === 'reveal') await reveal(req.runId);
    return {
      epoch: 0,
      result: receipt('observed', '已结束提问气泡'),
      ...(Array.isArray(outcome) ? { answers: outcome } : {}),
    };
  }
  async function request(req: ComputerHostRequest) {
    if (req.kind !== 'bind') {
      if (req.kind === 'prompt') return askUser(req);
      if (req.kind === 'unsuspend' || req.kind === 'end') bubble?.abort();
      if (req.kind === 'reveal') {
        await reveal(req.runId);
        return { epoch: 0, result: receipt('observed', '已更新') };
      }
      if (req.kind === 'end' && prompt?.runId === req.runId) {
        decline();
        throw Error('申请取消');
      }
      if (!controller) throw Error('无活动任务');
      return controller.request(req);
    }
    let selection = selected;
    if (req.interactive) {
      const gesture = gestures.get(req.requestKey);
      gestures.delete(req.requestKey);
      if (
        !supported ||
        !gesture ||
        gesture.sessionId !== req.sessionId ||
        gesture.expires < Date.now() ||
        prompt ||
        selected ||
        (controller && !controller.closed()) ||
        !options.parent()?.isVisible() ||
        options.parent()?.isMinimized()
      )
        throw Error('不是有效的用户请求');
      preparing = undefined;
      const mode = computerStartMode(prefs, req.permissionMode === 'full', req.vision);
      if (mode.kind === 'unavailable') {
        notice = { sessionId: req.sessionId, text: mode.message };
        throw Error(mode.message);
      }
      if (mode.kind === 'direct') {
        // Reserve the controller before any async checks so cancellation
        // cannot race a late model response into a new desktop session.
        selection = desktopSelection(
          req.sessionId,
          { source: 'settings', route: req.route },
          gesture.fingerprint,
          displayLayout().key,
          req.ticket,
        );
      } else {
        const choice = Promise.withResolvers<Choice | undefined>();
        lastPoll = Date.now();
        prompt = {
          id: req.ticket,
          sessionId: req.sessionId,
          runId: req.runId,
          vision: req.vision,
          full: req.permissionMode === 'full',
          expires: Date.now() + 120000,
          choose: choice.resolve,
        };
        selection = await choice.promise;
        if (!selection) throw Error('未取得本轮授权');
      }
      selection.requestKey = req.requestKey;
      if (selection.fingerprint !== gesture.fingerprint) throw Error('模型已变更');
    } else if (prompt) throw Error('已有电脑申请');
    if (
      !selection ||
      selection.ticket !== req.ticket ||
      selection.expires < Date.now() ||
      selection.sessionId !== req.sessionId ||
      selection.requestKey !== req.requestKey ||
      !available() ||
      (selection.visual && !req.vision) ||
      (controller && !controller.closed())
    )
      throw Error('电脑选择已失效');
    selected = undefined;
    preparing = undefined;
    choices.clear();
    lastPoll = Date.now();
    offer = undefined;
    const startEpoch = epoch;
    const common = {
      pointer: pointer.show,
      glow: glow.show,
      probe: api(),
      open,
      writable,
      sameRoute: async () => selection.fingerprint === fingerprint(await options.connection()),
      invalidate(id: string, cancel: boolean) {
        options.invalidate(id, cancel);
        void refreshPending();
      },
    };
    const current = (controller =
      'desktop' in selection
        ? createDesktopController(
            {
              ...common,
              capture: desktopCapture(api()),
              input: desktopInput(),
              bar(controls) {
                const bar = desktopBar(options.parent()!, controls, theme);
                indicator = bar;
                return {
                  ...bar,
                  dispose() {
                    if (indicator === bar) indicator = undefined;
                    bar.dispose();
                  },
                };
              },
              layout: () => displayLayout().key,
              verifyGame: (target) => verifyCandidate(gameRoot, target),
              openGame: (target, signal) => openGame(gameRoot, target, signal, true),
            },
            req,
            selection,
          )
        : createController(
            {
              ...common,
              confirm: visualConfirmation(api()),
              openGame: (target, signal, continuous) =>
                openGame(gameRoot, target, signal, continuous),
              stopShortcut: prefs.shortcut,
              ask,
              available,
            },
            req,
            selection,
          ));
    try {
      const connection = await options.connection();
      if (selection.fingerprint !== fingerprint(connection)) throw Error('模型已变更');
      if ('desktop' in selection && selection.grant.source === 'settings') {
        if (
          computerStartMode(prefs, req.permissionMode === 'full', req.vision).kind !== 'direct' ||
          computerModelRoute(connection) !== selection.grant.route ||
          !writable()
        )
          throw Error('当前无法直接控制桌面');
        await refreshPending();
        if (pending) throw Error('上次操作待核对');
      }
      // start() itself minimizes the main window once the desktop bar is visible.
      if (startEpoch !== epoch || current.closed() || current !== controller || !available())
        throw Error('控制已取消');
      const result = await current.start();
      health = '组件正常';
      return result;
    } catch {
      if (
        startEpoch === epoch &&
        !current.closed() &&
        'desktop' in selection &&
        selection.grant.source === 'settings'
      )
        notice = {
          sessionId: req.sessionId,
          text: pending
            ? '请先核对上一次电脑操作的结果。'
            : !writable()
              ? '停止快捷键不可用，请在「设置 → 电脑控制」更换快捷键。'
              : '桌面控制未启动，请检查当前模型和电脑控制设置。',
        };
      current.stop(false);
      message = '未授权或窗口不可用，请重新选择。';
      throw Error('电脑任务未启动');
    }
  }
  function arm(input: StartChatRunInput, direct: boolean, connection: unknown, sentAt: number) {
    if (sentAt !== epoch) {
      if (input.computerTicket) throw Error('电脑控制设置或会话已更改');
      return;
    }
    if (direct) {
      preparing = undefined;
      notice = undefined;
    }
    if (!input.computerTicket) {
      if (supported && direct && input.requestKey)
        gestures.set(input.requestKey, {
          sessionId: input.sessionId ?? sessionIdForRequest(input.requestKey),
          fingerprint: fingerprint(connection),
          expires: Date.now() + 300000,
        });
      return;
    }
    if (
      !direct ||
      !available() ||
      !selected ||
      selected.ticket !== input.computerTicket ||
      selected.sessionId !== input.sessionId ||
      selected.requestKey ||
      selected.expires < Date.now()
    )
      throw Error('请重新选择窗口');
    if (selected.fingerprint !== fingerprint(connection)) {
      selected = undefined;
      throw Error('模型已变更，请重新选择窗口');
    }
    selected.requestKey = input.requestKey;
  }
  async function refreshPending() {
    try {
      pending = !!(await options.pending());
    } catch {
      pending = true;
    }
  }
  let polled = 0;
  const modelChanged = new Error('模型连接已变更，请刷新窗口列表后重新选择。');
  async function ui(raw: unknown, pickerGrant?: boolean): Promise<ComputerView> {
    const input = desktopRequest.parse(raw);
    const requestedAt = epoch;
    message = '';
    try {
      if (input.kind === 'view') {
        lastPoll = Date.now();
        if (input.sessionId !== undefined) {
          if (input.sessionId !== viewedSession) {
            if (viewedSession !== undefined) {
              epoch++;
              choices.clear();
              offer = undefined;
            }
            viewedSession = input.sessionId;
            for (const [key, gesture] of gestures)
              if (gesture.sessionId !== input.sessionId) gestures.delete(key);
            if (preparing && preparing.sessionId !== input.sessionId) preparing = undefined;
            if (notice && notice.sessionId !== input.sessionId) notice = undefined;
          }
          if (prompt && input.sessionId !== prompt.sessionId) decline();
          if (controller && controller.task.sessionId !== input.sessionId) {
            if (controller.task.desktop) controller.stop(true);
            else controller.pause('会话已切换');
          }
          if (selected && selected.sessionId !== input.sessionId) selected = undefined;
        }
        if (prefs.enabled && Date.now() - polled > 3000) {
          polled = Date.now();
          await refreshPending();
        }
      } else if (input.kind === 'decline') {
        if (prompt?.id === input.promptId) decline();
      } else if (input.kind === 'stop') stop();
      else if (input.kind === 'pause') controller?.pause();
      else if (input.kind === 'resume') {
        if (available() && (!controller?.task.desktop || pickerGrant === true))
          await controller?.resume();
      } else if (input.kind === 'discard') {
        invalidateSends();
      } else if (input.kind === 'settings' && supported) {
        const { kind: _kind, ...next } = input;
        // Only an explicit click in Settings can opt into automatic desktop access.
        if (
          !next.confirmBeforeControl &&
          ((prefs.confirmBeforeControl &&
            (pickerGrant !== true || next.enabled !== prefs.enabled)) ||
            (next.enabled && !prefs.enabled && pickerGrant !== false))
        )
          throw Error('需要在设置中确认');
        if (!next.enabled) stop();
        if (controller && !controller.closed()) throw Error('任务正在运行');
        // With no picker there is no later offer to resolve an occupied stop key.
        if (
          next.enabled &&
          !next.confirmBeforeControl &&
          (!prefs.enabled || prefs.confirmBeforeControl) &&
          next.shortcut === prefs.shortcut
        )
          next.shortcut = desktopShortcut();
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify({ kind: 'settings', ...next }));
        if (
          next.confirmBeforeControl !== prefs.confirmBeforeControl ||
          next.allowWindowSelection !== prefs.allowWindowSelection
        )
          stop();
        else if (next.enabled !== prefs.enabled) invalidateSends();
        prefs = next;
        shortcut();
      } else if (input.kind === 'prepare-desktop') {
        if (
          !available() ||
          prefs.confirmBeforeControl ||
          prompt ||
          (controller && !controller.closed())
        )
          throw Error('电脑控制不可用');
        const entry = (preparing = { sessionId: input.sessionId });
        selected = undefined;
        const connection = await options.connection();
        const route = computerModelRoute(connection);
        const vision =
          resolveEffectiveModelInfo(connection).imageInputSupported &&
          connection.imageInputEnabled !== false;
        await refreshPending();
        if (
          preparing !== entry ||
          !available() ||
          prefs.confirmBeforeControl ||
          prompt ||
          (controller && !controller.closed())
        )
          throw Error('控制已取消');
        preparing = undefined;
        if (!route || !vision) message = '请先切换到支持截图和工具调用的模型。';
        else if (pending) message = '请先核对上一次电脑操作的结果。';
        else if (!writable()) message = '停止快捷键不可用，请在「设置 → 电脑控制」更换快捷键。';
        else
          selected = desktopSelection(
            input.sessionId,
            { source: 'settings', route },
            fingerprint(connection),
            displayLayout().key,
          );
      } else if (input.kind === 'resolve') {
        if (controller && !controller.closed()) {
          message = '请先停止电脑任务，再核对。';
        } else {
          const action = await options.pending(),
            parent = options.parent();
          if (action && parent) {
            const { response } = await dialog.showMessageBox(parent, {
              type: 'warning',
              title: 'LimeA · 人工核对',
              message: '请在目标应用中核实上一步操作结果',
              detail:
                new Date(action.at).toLocaleString() +
                ' · ' +
                action.action +
                '\n仅记录核对结果，不会重新执行。',
              buttons: ['暂不处理', '已生效', '未生效'],
              noLink: true,
              defaultId: 0,
              cancelId: 0,
            });
            if (response === 1 || response === 2) await options.resolve(action.id, response === 1);
          }
          await refreshPending();
        }
      } else if (
        input.kind === 'desktop-offer' &&
        prefs.confirmBeforeControl &&
        supported &&
        (!controller || controller.closed())
      ) {
        offer = undefined;
        const connection = await options.connection();
        const route = computerModelRoute(connection);
        const vision =
          prompt?.vision ??
          (resolveEffectiveModelInfo(connection).imageInputSupported &&
            connection.imageInputEnabled !== false);
        if (route && vision && prompt?.full !== false) {
          const layout = displayLayout();
          await refreshPending();
          if (requestedAt !== epoch || !prefs.confirmBeforeControl) throw Error('授权请求已失效');
          offer = {
            id: randomUUID(),
            fingerprint: fingerprint(connection),
            route,
            layout: layout.key,
            displays: layout.count,
            shortcut: desktopShortcut(),
          };
        }
      } else if (input.kind === 'select' && input.desktop) {
        const grant = offer;
        offer = undefined;
        if (
          !prefs.confirmBeforeControl ||
          !grant ||
          grant.id !== input.id ||
          !pickerGrant ||
          !input.actions ||
          !input.visual ||
          !input.screenshots
        )
          throw Error('需要本轮桌面授权');
        const current = fingerprint(await options.connection());
        if (grant.fingerprint !== current) throw modelChanged;
        if (
          requestedAt !== epoch ||
          !prefs.confirmBeforeControl ||
          !supported ||
          !options.parent()?.isFocused() ||
          options.parent()?.isMinimized() ||
          pending ||
          (controller && !controller.closed()) ||
          input.promptId !== prompt?.id ||
          (prompt && (!prompt.full || !prompt.vision || prompt.sessionId !== input.sessionId)) ||
          grant.layout !== displayLayout().key
        )
          throw Error('桌面授权已失效');
        if (!prefs.enabled || !writable()) {
          const next = { ...prefs, enabled: true, shortcut: grant.shortcut };
          mkdirSync(dir, { recursive: true });
          writeFileSync(file, JSON.stringify({ kind: 'settings', ...next }));
          prefs = next;
          shortcut();
        }
        if (!available() || !writable()) throw Error('停止快捷键不可用');
        const next = desktopSelection(
          input.sessionId,
          { source: 'picker', route: grant.route },
          grant.fingerprint,
          grant.layout,
          prompt?.id,
        );
        choices.clear();
        if (prompt) {
          const p = prompt;
          prompt = undefined;
          p.choose(next);
        } else selected = next;
      } else if (
        available() &&
        (!controller || controller.closed() || (controller.task.paused && !controller.task.desktop))
      ) {
        if (input.kind === 'windows' && canSelectComputerWindow(prefs)) {
          offer = undefined;
          choices.clear();
          const connection = await options.connection();
          const route = computerModelRoute(connection);
          if (!route) throw Error('没有可用的模型连接');
          const model = fingerprint(connection);
          const candidates = api().list();
          const game = candidates.find((t) => t.game);
          const verified = game && (await verifyCandidate(gameRoot, game));
          if (requestedAt === epoch && available() && canSelectComputerWindow(prefs)) {
            choices.clear();
            for (const target of candidates)
              if (!target.game || (verified && game === target))
                choices.set(randomUUID(), { target, fingerprint: model, route });
          }
        } else if (input.kind === 'select') {
          if (pickerGrant === undefined || !canSelectComputerWindow(prefs))
            throw Error('需要点击授权按钮');
          const live = fingerprint(await options.connection());
          if (
            requestedAt !== epoch ||
            !available() ||
            !canSelectComputerWindow(prefs) ||
            (controller && !controller.closed() && !controller.task.paused) ||
            input.promptId !== prompt?.id ||
            (prompt && prompt.sessionId !== input.sessionId)
          )
            throw Error('申请已失效');
          if (
            input.visual &&
            (!input.actions ||
              !input.screenshots ||
              !writable() ||
              pending ||
              prompt?.vision === false)
          )
            throw Error('缺少视觉授权');
          const choice = choices.get(input.id);
          choices.clear();
          if (!choice || (choice.target.game && !input.visual)) throw Error('选择无效');
          if (choice.fingerprint !== live) throw modelChanged;
          const { target } = choice;
          api().verify(target);
          const next = {
            fingerprint: choice.fingerprint,
            ...(pickerGrant ? { pickerGrant: choice.route } : {}),
            ticket: prompt?.id ?? randomUUID(),
            visual: !!input.visual,
            target,
            expires: Date.now() + 300000,
            sessionId: input.sessionId,
            screenshots: input.screenshots,
            actions: input.actions && writable(),
          };
          if (prompt) {
            const p = prompt;
            prompt = undefined;
            p.choose(next);
          } else if (controller && !controller.closed()) {
            if (!controller.task.paused || next.sessionId !== controller.task.sessionId)
              throw Error('任务状态改变');
            await controller.resume(next);
          } else selected = next;
        } else if (input.kind === 'health' && !checking && (!controller || controller.closed())) {
          checking = true;
          health = '检测中';
          try {
            const native = await open(AbortSignal.timeout(20000));
            health = '组件正常';
            void native.dispose().catch(() => {
              health = '组件清理异常';
            });
          } catch {
            health = '组件不可用，请检查安装文件或系统权限';
          } finally {
            checking = false;
          }
        }
      }
    } catch (error) {
      message =
        error === modelChanged
          ? modelChanged.message
          : '操作不可用，请检查所选窗口、权限或当前任务。';
    }
    const task = controller && !controller.closed() ? controller.task : undefined;
    const view: ComputerView = {
      ...prefs,
      supported,
      health,
      hotkey: writable(),
      message,
      pending,
    };
    if (input.kind === 'view' && notice && notice.sessionId === input.sessionId)
      view.notice = notice.text;
    if (prompt)
      view.prompt = {
        id: prompt.id,
        sessionId: prompt.sessionId,
        vision: prompt.vision,
        full: prompt.full,
      };
    if (input.kind === 'desktop-offer' && offer) {
      view.desktopChoice = { id: offer.id, displays: offer.displays, shortcut: offer.shortcut };
      view.pickerRoute = offer.route;
    }
    if (input.kind === 'windows' && canSelectComputerWindow(prefs)) {
      view.choices = Array.from(choices, ([id, { target: t }]) => ({
        id,
        label: t.label,
        game: !!t.game,
      }));
      const first = choices.values().next().value;
      if (first) view.pickerRoute = first.route;
    }
    if (selected)
      view.selection = {
        ticket: selected.ticket,
        label: 'desktop' in selected ? '整个桌面' : selected.target.label,
        sessionId: selected.sessionId,
      };
    if (task) {
      const { image, summary, ...base } = task;
      view.task = {
        ...base,
        ...(input.kind === 'view' && input.preview && input.sessionId === task.sessionId
          ? { ...(image ? { image } : {}), ...(summary ? { summary } : {}) }
          : {}),
      };
    }
    return view;
  }
  return {
    sendEpoch: () => epoch,
    arm,
    request,
    ui,
    attach,
    revoke: stop,
    setAppearance(value: ControlAppearance) {
      theme = value.colorScheme;
      indicator?.setTheme(theme);
      pointer.setTheme(theme);
      glow.setAppearance(value);
    },
    // Invalidate before the permission update crosses IPC, including pending selection and UAC.
    permissionChanging(sessionId: string) {
      epoch++;
      offer = undefined;
      choices.clear();
      if (preparing?.sessionId === sessionId) preparing = undefined;
      for (const [key, gesture] of gestures)
        if (gesture.sessionId === sessionId) gestures.delete(key);
      if (prompt?.sessionId === sessionId) decline();
      if (selected?.sessionId === sessionId) {
        selected = undefined;
        choices.clear();
      }
      if (controller?.task.sessionId === sessionId) controller.stop(true);
    },
    cancel(id: string) {
      if (prompt?.runId === id) decline();
      if (controller?.runId === id) controller.stop(false);
    },
    async dispose() {
      shutdown.abort();
      stop();
      pointer.dispose();
      glow.dispose();
      clearInterval(timer);
      powerMonitor.off('lock-screen', stop);
      powerMonitor.off('suspend', stop);
      if (registered) globalShortcut.unregister(registered);
      await Promise.allSettled([...draining]);
    },
  };
}
