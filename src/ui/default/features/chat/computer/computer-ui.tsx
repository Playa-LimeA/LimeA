import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import { Monitor, Pause, Play, Square, X } from 'lucide-react';
import {
  shortcuts,
  computerStartMode,
  canSelectComputerWindow,
  type ComputerPreferences,
  type DesktopRequest,
  type ComputerView,
} from '../../../../../shared/contracts/computer-use';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../../../components/ui/dialog';
import { Button } from '../../../components/ui/button';
import { Switch } from '../../../components/ui/switch';
import { Select } from '../../../components/ui/select';
import './computer.css';

type Services = { computerRequest(input: DesktopRequest): Promise<ComputerView> };
export const PickComputer = createContext<(() => void) | undefined>(undefined);

const preferences = ({
  actions,
  enabled,
  screenshots,
  shortcut,
  confirmBeforeControl,
  allowWindowSelection,
}: ComputerPreferences) => ({
  confirmBeforeControl,
  allowWindowSelection,
  actions,
  enabled,
  screenshots,
  shortcut,
});
export function useComputer(
  services: Services,
  sessionId: string | null,
  active: boolean,
  fullAccess: boolean,
  vision: boolean,
  mounted = true,
) {
  const [view, set] = useState<ComputerView>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [pickError, setPickError] = useState('');
  useEffect(() => {
    setPickError('');
    setOpen(false);
  }, [sessionId, active]);
  const revision = useRef(0);
  const request = useCallback(
    async (input: DesktopRequest) => {
      const id = ++revision.current;
      try {
        const result = await services.computerRequest(input);
        if (id === revision.current) {
          set(result);
          if (input.kind !== 'view') setError(result.message);
        }
        return result;
      } catch {
        if (id === revision.current) setError('无法连接电脑控制组件。');
      }
    },
    [services],
  );
  // The team workspace deactivates every chat surface, so no replacement poll is guaranteed.
  useEffect(() => {
    if (!mounted || !active || !services.computerRequest) return;
    return () => {
      void services.computerRequest({ kind: 'view', sessionId: '' }).catch(() => {});
    };
  }, [services, mounted, active]);
  const polling = !!view?.task || !!view?.prompt;
  useEffect(() => {
    if (!services.computerRequest || !mounted) return;
    const poll = () => void request({ kind: 'view', sessionId: active ? (sessionId ?? '') : '' });
    poll();
    const timer = setInterval(poll, polling ? 900 : 3500);
    return () => clearInterval(timer);
  }, [services, request, sessionId, active, polling, mounted]);
  const selection = view?.selection?.sessionId === sessionId ? view.selection : undefined;
  return {
    view,
    selection,
    vision,
    sessionId,
    open,
    setOpen,
    error,
    setError,
    request,
    pickError,
    pick: () => {
      if (!sessionId || !view) return;
      setPickError('');
      setError('');
      const mode = computerStartMode(view, fullAccess, vision);
      if (mode.kind === 'unavailable') {
        setPickError(mode.message);
        return;
      }
      if (mode.kind === 'direct') {
        if (!selection)
          void request({ kind: 'prepare-desktop', sessionId }).then((result) => {
            setPickError(result?.message ?? '无法连接电脑控制组件。');
          });
        return;
      }
      setOpen(true);
    },
  };
}
type State = ReturnType<typeof useComputer>;
function Warning({ view }: { view: ComputerView }) {
  if (!view.supported) return <p role="alert">{view.health}</p>;
  return view.enabled && !view.hotkey ? (
    <p role="alert">停止快捷键不可用，请换一个快捷键。当前只能读取。</p>
  ) : null;
}
export function ComputerPicker({ state, fullAccess }: { state: State; fullAccess: boolean }) {
  const { open, setOpen, sessionId, view, request, error } = state;
  const [picker, list] = useState<ComputerView>(),
    [selected, select] = useState('');
  const windows = picker?.choices;
  const elevated = !!windows?.find((w) => w.id === selected)?.game;
  const prompt = view?.prompt;
  const full = prompt?.full ?? fullAccess;
  const [game, setGame] = useState(false);
  const [single, setSingle] = useState(false);
  const vision = prompt?.vision ?? state.vision;
  const canDesktop = full && vision && !view?.task && !!view?.supported;
  const canChoose = !!view && canSelectComputerWindow(view);
  const desktop = canDesktop && (!canChoose || !single);
  const desktopShortcut = desktop ? view?.shortcut : undefined;
  const generation = useRef(0);
  const close = () => {
    setOpen(false);
    setSingle(false);
    if (prompt) void request({ kind: 'decline', promptId: prompt.id });
  };
  const [screenshots, visual] = useState(false),
    [actions, write] = useState(false);
  const refresh = useCallback(async () => {
    select('');
    setGame(false);
    list(undefined);
    const current = ++generation.current;
    const result = await request({ kind: desktop ? 'desktop-offer' : 'windows' });
    if (generation.current === current) list(result);
  }, [request, desktop]);
  useEffect(() => {
    if (!open && !prompt) setSingle(false);
  }, [open, prompt]);
  useEffect(() => {
    if (
      (open || prompt?.id) &&
      view?.confirmBeforeControl &&
      (desktop || (canChoose && view.enabled))
    ) {
      setGame(false);
      visual(!!view?.screenshots);
      write(!!view?.actions);
      void refresh();
    }
  }, [
    open,
    prompt?.id,
    view?.enabled,
    view?.confirmBeforeControl,
    canChoose,
    view?.screenshots,
    view?.actions,
    desktopShortcut,
    desktop,
    refresh,
  ]);
  if (!view || !sessionId || !view.confirmBeforeControl || (!desktop && !canChoose)) return null;
  const choice = {
    kind: 'select',
    id: desktop ? (picker?.desktopChoice?.id ?? '') : selected,
    ...(desktop ? { desktop: true as const } : {}),
    sessionId,
    ...(prompt ? { promptId: prompt.id } : {}),
    visual: desktop || game,
    screenshots: desktop || game || (screenshots && vision),
    actions: desktop || ((game || actions) && view.hotkey && !view.pending),
  } satisfies DesktopRequest;
  return (
    <Dialog open={open || !!prompt} onOpenChange={(v) => (v ? setOpen(true) : close())}>
      <DialogContent className="computer-dialog">
        <DialogTitle>{prompt ? '助手申请电脑控制' : '电脑控制'}</DialogTitle>
        <DialogDescription>
          {desktop ? (
            prompt ? (
              '本轮授权一次，助手将直接观察桌面、自主切换窗口并操作键鼠。'
            ) : (
              '下一条消息发送后开始，任务结束即停止共享。'
            )
          ) : (
            <>
              {full
                ? prompt || view.task
                  ? '授权后继续当前任务，仅限所选窗口。'
                  : '仅供下一条消息使用，发送后开始。'
                : '仅限你选择的窗口。'}
              窗口列表留在本机。
            </>
          )}
        </DialogDescription>
        {canDesktop && canChoose && (
          <div className="computer-scope" role="group" aria-label="控制范围">
            <button type="button" aria-pressed={desktop} onClick={() => setSingle(false)}>
              整个桌面
            </button>
            <button type="button" aria-pressed={!desktop} onClick={() => setSingle(true)}>
              仅一个窗口
            </button>
          </div>
        )}
        {(!desktop || picker?.desktopChoice?.shortcut === view.shortcut) && <Warning view={view} />}
        {view.enabled &&
          !view.hotkey &&
          !view.task &&
          (!desktop || picker?.desktopChoice?.shortcut === view.shortcut) && (
            <label>
              备用停止快捷键
              <select
                value={view.shortcut}
                onChange={(e) =>
                  void request({
                    kind: 'settings',
                    ...preferences(view),
                    shortcut: e.target.value as ComputerPreferences['shortcut'],
                  })
                }
              >
                {shortcuts.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          )}
        {desktop ? (
          <div className="computer-body">
            {!picker ? (
              '正在读取显示器信息…'
            ) : picker.desktopChoice ? (
              <div className="computer-share">
                <div>
                  <Monitor size={17} />
                  <strong>所有显示器 · {picker.desktopChoice.displays} 台</strong>
                </div>
                <p>桌面截图和窗口标题会发送给当前模型，画面可能包含通知和其他应用内容。</p>
                <small>{picker.pickerRoute}</small>
              </div>
            ) : (
              <p role="alert">
                当前模型暂时无法接收桌面画面。
                {canChoose ? '可改选「仅一个窗口」读取控件。' : '请切换到支持图片的模型。'}
              </p>
            )}
            <p>
              完全访问 · 任务完成后自动结束。可用悬浮条接管或停止，紧急停止键为{' '}
              {picker?.desktopChoice?.shortcut ?? view.shortcut}。
            </p>
            <small>
              本轮仍可使用当前权限档位下的文件、命令、搜索、插件、记忆、定时任务和子代理，画面内容会影响助手如何使用它们。
            </small>
            <small>向高权限游戏发送输入时，Windows 可能单独要求授权游戏助手。</small>
            {view.pending && <p role="alert">上次操作仍待核对，请先在电脑控制栏中核对。</p>}
            {error && (
              <Button variant="ghost" onClick={() => void refresh()}>
                刷新
              </Button>
            )}
          </div>
        ) : view.enabled ? (
          <div className="computer-body">
            <div className="computer-row">
              <strong>选择窗口</strong>
              <Button variant="ghost" onClick={() => void refresh()}>
                刷新
              </Button>
            </div>
            <div className="computer-list">
              {windows === undefined
                ? '正在读取…'
                : !windows.length
                  ? '暂无可用窗口。请打开普通桌面应用，保持窗口可见。'
                  : windows.map((w) => (
                      <button
                        type="button"
                        key={w.id}
                        aria-pressed={w.id === selected}
                        onClick={() => {
                          select(w.id);
                          setGame(!!w.game);
                        }}
                        title={w.label}
                      >
                        <Monitor size={16} />
                        {w.label}
                        {w.game ? ' · 星穹铁道（需 Windows 授权）' : ''}
                      </button>
                    ))}
            </div>
            <label>
              <input
                type="checkbox"
                disabled={game || !vision}
                checked={game || (screenshots && vision)}
                onChange={(e) => visual(e.target.checked)}
              />{' '}
              允许发送所选窗口截图
            </label>
            <label>
              <input
                type="checkbox"
                disabled={game || !view.hotkey || view.pending}
                checked={view.hotkey && !view.pending && (game || actions)}
                onChange={(e) => write(e.target.checked)}
              />{' '}
              允许常规操作
            </label>
            <label>
              <input
                type="checkbox"
                checked={game}
                disabled={elevated || !view.hotkey || view.pending || !vision}
                onChange={(e) => setGame(e.target.checked)}
              />{' '}
              纯视觉与前台键鼠（游戏、自绘窗口）
            </label>
            {!vision && (
              <p role="alert">
                当前模型通道不能直接接收图片。游戏操作请先换用支持图片和工具调用的模型。
              </p>
            )}
            {elevated && (
              <small>
                游戏输入助手 LimeAGame.exe 会单独请求 Windows 管理员权限，用于向游戏发送键鼠输入。
              </small>
            )}
            {full && selected && picker?.pickerRoute && (
              <small>
                本轮{game ? '截图' : choice.screenshots ? '控件文字和截图' : '控件文字'}将发送至{' '}
                {picker.pickerRoute}。模型回复可能保留所见内容。
              </small>
            )}
            {full && (game || actions) && view.hotkey && !view.pending && (
              <strong>完全访问 · 助手将连续操作，直到完成、停止或你接管。操作可能自动保存。</strong>
            )}
            {game && (
              <small>
                将发送窗口截图并使用真实键鼠。授权后请切到目标窗口。
                {!full && '每一步按 Ctrl + Alt + Shift + F8 确认。'}
                请勿用于登录、购买或涉及敏感信息的界面。
              </small>
            )}
            <small>
              本轮仍可使用当前权限档位下的文件、命令、搜索、插件、记忆、定时任务和子代理，画面内容会影响助手如何使用它们。
            </small>
            <small>请勿选择含隐私、凭据或支付信息的窗口。紧急停止 {view.shortcut}</small>
          </div>
        ) : (
          <p>启用后可以选择本轮控制的窗口。任务结束后自动停止。</p>
        )}
        {error && <p role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            取消
          </Button>
          {view.enabled || desktop ? (
            <Button
              data-computer-choice={JSON.stringify(choice)}
              data-computer-grant={full ? 'full' : 'standard'}
              disabled={
                desktop
                  ? !picker?.desktopChoice ||
                    (view.enabled &&
                      !view.hotkey &&
                      picker.desktopChoice.shortcut === view.shortcut) ||
                    view.pending
                  : !selected || (game && (!view.hotkey || view.pending || !vision))
              }
              onClick={() =>
                void (async () => {
                  const result = await request(choice);
                  if (result?.selection || (result?.task && !result.task.paused)) setOpen(false);
                })()
              }
            >
              {desktop
                ? !view.enabled
                  ? '启用并授权本轮'
                  : prompt
                    ? '授权并继续'
                    : '授权本轮'
                : prompt || view.task
                  ? '授权并继续'
                  : full
                    ? '授权本轮'
                    : '用于本轮'}
            </Button>
          ) : (
            <Button
              disabled={!view.supported}
              onClick={() =>
                void request({ kind: 'settings', ...preferences(view), enabled: true })
              }
            >
              启用电脑控制
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export function ComputerChip({ state }: { state: State }) {
  if (!state.selection) {
    const notice = state.pickError || state.view?.notice;
    return notice && !state.open && !state.view?.task && !state.view?.prompt ? (
      <p role="status">{notice}</p>
    ) : null;
  }
  return (
    <div className="computer-chip">
      {state.view?.confirmBeforeControl ? (
        <button type="button" onClick={state.pick}>
          <Monitor size={15} />
          电脑控制 · {state.selection.label}
        </button>
      ) : (
        <span>
          <Monitor size={15} />
          电脑控制 · {state.selection.label}
        </span>
      )}
      <button
        type="button"
        aria-label="移除电脑控制"
        onClick={() => void state.request({ kind: 'discard' })}
      >
        <X size={14} />
      </button>
    </div>
  );
}
export function ComputerBar({ state }: { state: State }) {
  const { request, view, sessionId } = state,
    task = view?.task;
  if (!task && !view?.pending) return null;
  return (
    <div
      className="computer-bar"
      role="status"
      data-paused={task?.paused || !task || task.waitingForWindow}
    >
      <span className="computer-mark" aria-hidden="true">
        <i />
      </span>
      {task ? (
        <>
          <div className="computer-copy" title={task.label}>
            <strong>
              {task.paused
                ? '已暂停'
                : task.waitingForWindow
                  ? '请切到目标窗口'
                  : task.continuous
                    ? '完全访问 · 连续操作中'
                    : task.visual
                      ? '前台键鼠 · 逐步确认'
                      : '电脑控制中'}
            </strong>
            <span>{task.label}</span>
          </div>
          {!task.desktop &&
            task.paused &&
            sessionId === task.sessionId &&
            view &&
            canSelectComputerWindow(view) && (
              <button type="button" onClick={state.pick}>
                切换窗口
              </button>
            )}
          <button
            type="button"
            data-computer-resume={task.paused ? 'true' : undefined}
            disabled={task.paused && task.sessionId !== sessionId}
            onClick={() => void request({ kind: task.paused ? 'resume' : 'pause' })}
          >
            {task.paused ? (
              <>
                <Play size={14} />
                继续
              </>
            ) : (
              <>
                <Pause size={14} />
                暂停并接管
              </>
            )}
          </button>
          <button
            type="button"
            data-action="stop"
            title={view.shortcut}
            onClick={() => void request({ kind: 'stop' })}
          >
            <Square size={13} />
            停止
          </button>
        </>
      ) : (
        <>
          <div className="computer-copy">
            <strong>上一步电脑操作需要核对</strong>
          </div>
          <button type="button" onClick={() => void request({ kind: 'resolve' })}>
            核对结果
          </button>
        </>
      )}
    </div>
  );
}
export function ComputerPanel({
  services,
  active,
  sessionId,
}: {
  services: Services;
  active: boolean;
  sessionId: string | null;
}) {
  const [view, set] = useState<ComputerView>();
  useEffect(() => {
    if (!active || !sessionId) return;
    let current = true;
    const poll = () =>
      void services
        .computerRequest({ kind: 'view', sessionId, preview: true })
        .then((v) => {
          if (current) set(v);
        })
        .catch(() => {});
    poll();
    const timer = setInterval(poll, 1400);
    return () => {
      current = false;
      clearInterval(timer);
      set(undefined);
    };
  }, [services, active, sessionId]);
  const task = view?.task?.sessionId === sessionId ? view.task : undefined;
  const img = task?.image,
    point = task?.point;
  return (
    <section className="computer-body computer-panel">
      <strong>电脑控制</strong>
      {task ? (
        <>
          <h3>{task.label}</h3>
          <p>
            {task.paused
              ? '已暂停'
              : task.continuous
                ? '完全访问 · 连续操作'
                : task.actions
                  ? '可操作'
                  : '只读'}{' '}
            · {task.desktop ? '整个桌面' : task.screenshots ? '允许窗口截图' : '仅文字'}
          </p>
          {task.point && <small>操作前画面 · 标记为上次操作位置</small>}
          {task.at && (
            <small>
              {new Date(task.at).toLocaleTimeString()} 采样{' '}
              {Date.now() - task.at > 60000 ? ' · 已过期' : ''}
            </small>
          )}
          {img && (
            <div className="computer-preview">
              <img
                src={'data:image/png;base64,' + img.data}
                alt={task.desktop ? '最近一次桌面采样' : '最近一次窗口采样'}
              />
              {point && (
                <i
                  style={{
                    left: (100 * point.x) / img.width + '%',
                    top: (100 * point.y) / img.height + '%',
                  }}
                />
              )}
            </div>
          )}
          {task.summary && <pre>{task.summary}</pre>}
          <strong>本轮操作</strong>
          {task.events.map((event, i) => (
            <div key={i}>{event}</div>
          ))}
        </>
      ) : (
        <p>
          从工作会话输入框的「＋」选择电脑控制。这里会显示最近一次窗口观察和本轮操作，任务结束即清除。
        </p>
      )}
    </section>
  );
}
export function ComputerSettings({ state }: { state: State }) {
  const v = state.view;
  if (!v) return null;
  const save = (patch: Partial<ComputerPreferences>) =>
    void state.request({ kind: 'settings', ...preferences(v), ...patch });
  const busy = !!v.task;
  const toggle = (
    key: Exclude<keyof ComputerPreferences, 'shortcut'>,
    label: string,
    description?: string,
  ) => (
    <div className="command-setting-row">
      <div>
        <label htmlFor={'computer-' + key}>{label}</label>
        {description && <p id={'computer-hint-' + key}>{description}</p>}
      </div>
      <Switch
        id={'computer-' + key}
        aria-label={label}
        aria-describedby={description ? 'computer-hint-' + key : undefined}
        data-computer-preference={key}
        disabled={!v.supported || (busy && key !== 'enabled')}
        checked={v[key]}
        onCheckedChange={(checked) => save({ [key]: checked })}
      />
    </div>
  );
  return (
    <section className="settings-page computer-settings">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>电脑控制</h1>
          <p>完全访问模式下默认控制整个桌面。任务结束后自动停止，也可以随时用悬浮条接管。</p>
        </header>
        <h2 className="settings-preference-heading">启动方式</h2>
        <div className="settings-preference-group">
          {toggle('enabled', '启用电脑控制', '在工作会话中使用。关闭后立即停止当前电脑任务。')}
          {toggle(
            'confirmBeforeControl',
            '启动前弹窗确认',
            v.confirmBeforeControl
              ? '关闭后，在完全访问模式下，助手可根据你发送的工作消息直接操作键鼠，所有屏幕画面和窗口标题会发给当前模型。'
              : v.enabled
                ? '完全访问下，助手可根据你发送的工作消息直接观察桌面、切换窗口并操作键鼠。所有屏幕画面和窗口标题会发给当前模型。'
                : '请先启用电脑控制。启用后，完全访问模式下将直接共享所有屏幕画面和窗口标题给当前模型，并允许助手操作键鼠。',
          )}
          {v.confirmBeforeControl &&
            toggle(
              'allowWindowSelection',
              '允许选择窗口',
              '确认时可从「整个桌面」切换到「仅一个窗口」。其他权限模式仅支持单窗口。',
            )}
        </div>
        {canSelectComputerWindow(v) && (
          <>
            <h2 className="settings-preference-heading">单窗口默认选项</h2>
            <div className="settings-preference-group">
              {toggle('screenshots', '允许发送窗口截图')}
              {toggle('actions', '允许常规操作')}
            </div>
          </>
        )}
        <h2 className="settings-preference-heading">停止与检测</h2>
        <div className="settings-preference-group">
          <div className="command-setting-row">
            <div>
              <label htmlFor="computer-shortcut">紧急停止</label>
              <p>按下快捷键立即结束本轮控制。开启免确认时若有冲突，会自动改用可用的快捷键。</p>
            </div>
            <Select
              id="computer-shortcut"
              value={v.shortcut}
              disabled={!v.supported || busy}
              options={shortcuts.map((key) => ({ value: key, label: key }))}
              onValueChange={(value) =>
                save({ shortcut: value as ComputerPreferences['shortcut'] })
              }
            />
          </div>
          <div className="command-setting-row">
            <div>
              <h3>Windows 组件</h3>
              <p>{v.health}</p>
            </div>
            <Button
              variant="outline"
              disabled={!v.enabled || busy}
              onClick={() => void state.request({ kind: 'health' })}
            >
              检测组件
            </Button>
          </div>
        </div>
        <Warning view={v} />
        {state.error && <p role="alert">{state.error}</p>}
      </div>
    </section>
  );
}
