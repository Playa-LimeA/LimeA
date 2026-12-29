import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { probeWindowsProcess } from '../../infrastructure/commands/windows-process-probe.ts';
export const sensitive =
  /密码|口令|验证码|密钥|支付|银行|令牌|登录|授权|安全桌面|凭据|管理员|password|passkey|passcode|verification code|one.time code|sign[ -]?in|log[ -]?in|credential|token\b|payment|banking|security key|authenticat|credit card|secret|private key|administrator|elevat/i;
const forbidden =
  /limea|chrome|edge|firefox|brave|opera|browser|vivaldi|iexplore|chromium|webkit|webview|electron|explorer|powershell|cmd\.exe|pwsh|conhost|terminal|bash|wsl|putty|ssh|mintty|wezterm|code\.exe|devenv|idea64|python|javaw?|node|wscript|cscript|mshta|script|autohotkey|regedit|taskmgr|control\.exe|rundll32|mmc\.exe|msiexec|systemsettings|security|key[s-]?helf|keepass|pass(word)?\.exe|1password|bitwarden|vault|credential|remote|mstsc|anydesk|teamviewer|dsh-cua|winlogon|applicationframehost|consent|runner|shell|sandbox|docker|vmware|virtualbox/i;
export interface DesktopBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface WindowTarget {
  minimized?: boolean;
  canvas?: boolean;
  game?: boolean;
  id: number;
  pid: number;
  start: string;
  exe: string;
  title: string;
  label: string;
  geometry: string;
  dpi: number;
}
export function windowProbe() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi').default;
  const user = koffi.load('user32.dll'),
    kernel = koffi.load('kernel32.dll'),
    adv = koffi.load('advapi32.dll');
  const top = user.func('uintptr_t GetTopWindow(uintptr_t)'),
    next = user.func('uintptr_t GetWindow(uintptr_t,uint32_t)'),
    visible = user.func('int IsWindowVisible(uintptr_t)'),
    minimized = user.func('int IsIconic(uintptr_t)'),
    enabled = user.func('int IsWindowEnabled(uintptr_t)'),
    pidFor = user.func('uint32_t GetWindowThreadProcessId(uintptr_t,void*)'),
    titleFor = user.func('int GetWindowTextW(uintptr_t,void*,int)'),
    rect = user.func('int GetWindowRect(uintptr_t,void*)'),
    dpiFor = user.func('uint32_t GetDpiForWindow(uintptr_t)'),
    popup = user.func('uintptr_t GetLastActivePopup(uintptr_t)'),
    classFor = user.func('int GetClassNameW(uintptr_t,void*,int)'),
    last = user.func('int GetLastInputInfo(void*)');
  const open = kernel.func('void* OpenProcess(uint32_t,int,uint32_t)'),
    query = kernel.func('int QueryFullProcessImageNameW(void*,uint32_t,void*,void*)'),
    close = kernel.func('int CloseHandle(uintptr_t)'),
    tick = kernel.func('uint32_t GetTickCount()');
  const token = adv.func('int OpenProcessToken(void*,uint32_t,void*)'),
    info = adv.func('int GetTokenInformation(uintptr_t,int,void*,uint32_t,void*)');
  const windowAttribute = koffi
    .load('dwmapi.dll')
    .func('int DwmGetWindowAttribute(uintptr_t,uint32_t,void*,uint32_t)');
  // On Windows x64 a by-value POINT consists of two adjacent signed 32-bit fields.
  const gui = user.func('int GetGUIThreadInfo(uint32_t,void*)');
  const foreground = user.func('uintptr_t GetForegroundWindow()'),
    pointWindow = user.func('uintptr_t WindowFromPoint(uint64_t)'),
    client = user.func('int ScreenToClient(uintptr_t,void*)'),
    clientRect = user.func('int GetClientRect(uintptr_t,void*)'),
    pressed = user.func('int16_t GetAsyncKeyState(int)'),
    cursor = user.func('int GetCursorPos(void*)');
  const monitor = user.func('uintptr_t MonitorFromPoint(uint64_t,uint32_t)'),
    root = user.func('uintptr_t GetAncestor(uintptr_t,uint32_t)'),
    post = user.func('int PostMessageW(uintptr_t,uint32_t,uintptr_t,intptr_t)');
  function packed(x: number, y: number) {
    const point = Buffer.alloc(8);
    point.writeInt32LE(x);
    point.writeInt32LE(y, 4);
    return point;
  }
  const metric = user.func('int GetSystemMetrics(int)'),
    openDesktop = user.func('uintptr_t OpenInputDesktop(uint32_t,int,uint32_t)'),
    desktopInfo = user.func('int GetUserObjectInformationW(uintptr_t,int,void*,uint32_t,void*)'),
    closeDesktop = user.func('int CloseDesktop(uintptr_t)'),
    restore = user.func('int ShowWindowAsync(uintptr_t,int)'),
    activate = user.func('int SetForegroundWindow(uintptr_t)');
  const pointerInput = user.func('uint32_t SendInput(uint32_t,void*,int)');
  function normalDesktop() {
    const handle = openDesktop(0, 0, 1);
    if (!handle) return false;
    try {
      const name = Buffer.alloc(256);
      return (
        !!desktopInfo(handle, 2, name, name.length, Buffer.alloc(4)) &&
        name.toString('utf16le').split('\0')[0]?.toLowerCase() === 'default'
      );
    } finally {
      closeDesktop(handle);
    }
  }
  function area(id: number) {
    const r = Buffer.alloc(16);
    if (!rect(id, r)) return;
    const x = r.readInt32LE(),
      y = r.readInt32LE(4);
    return { x, y, width: r.readInt32LE(8) - x, height: r.readInt32LE(12) - y };
  }
  // Whole-desktop grants may cross normal foreground apps, popups, browsers and the shell.
  // The original single-window inspection policy remains independent.
  function inspect(id: number, desktop = false, masks?: DesktopBounds[]): WindowTarget | undefined {
    if (
      !id ||
      !visible(id) ||
      (!desktop &&
        (minimized(id) || !enabled(id) || Number(next(id, 4)) !== 0 || Number(popup(id)) !== id))
    )
      return;
    const bytes = Buffer.alloc(4);
    if (windowAttribute(id, 14, bytes, 4) !== 0 || bytes.readUInt32LE()) return;
    if (!pidFor(id, bytes)) return;
    const pid = bytes.readUInt32LE();
    if (!pid || pid === process.pid) return;
    const mask = () => {
      if (masks && !minimized(id)) {
        const bounds = area(id);
        if (bounds && bounds.width > 0 && bounds.height > 0) masks.push(bounds);
      }
      return undefined;
    };
    const buf = Buffer.alloc(4096);
    const read = (len: number) => buf.toString('utf16le', 0, 2 * len);
    const title = read(titleFor(id, buf, 512));
    if (desktop && sensitive.test(title)) return mask();
    if (
      !desktop &&
      (!title.trim() ||
        title.length >= 511 ||
        sensitive.test(title) ||
        /[\p{Cc}\p{Cf}]/u.test(title))
    )
      return;
    const cls = read(classFor(id, buf, 256));
    if (desktop && /^(Credential Dialog Xaml Host|CredentialUIBroker|ConsentUx)/i.test(cls))
      return mask();
    if (
      desktop &&
      !title.trim() &&
      !/^(Shell_|Progman|WorkerW|#32768|Windows\.UI)/i.test(cls) &&
      !enabled(id)
    )
      return;
    if (
      !desktop &&
      (!cls ||
        /^(#32770|ConsoleWindowClass|Chrome_WidgetWin|Mozilla|CabinetWClass|Progman|Shell_|Windows\.UI)/i.test(
          cls,
        ))
    )
      return;
    const proc = open(4096, 0, pid);
    if (!proc) return;
    try {
      bytes.writeUInt32LE(2048);
      if (!query(proc, 0, buf, bytes)) return;
      const exe = read(bytes.readUInt32LE());
      if (
        desktop &&
        /^(?:consent|winlogon|LogonUI|CredentialUIBroker|LockApp|KeePass\w*|1Password|Bitwarden|KeyShelf|WindowsSecurity|SecurityHealthSystray)\.exe$/i.test(
          basename(exe),
        )
      )
        return mask();
      if (
        desktop &&
        /^(?:LimeA(?:Game)?|dsh-cua-windows|powershell|pwsh|cmd|conhost|WindowsTerminal|regedit|mmc)\.exe$/i.test(
          basename(exe),
        )
      )
        return;
      if (
        !/^[A-Za-z]:\\.*\.exe$/i.test(exe) ||
        (!desktop && forbidden.test(basename(exe))) ||
        exe.toLowerCase() === process.execPath.toLowerCase()
      )
        return;
      const game = /^StarRail\.exe$/i.test(basename(exe)) && cls === 'UnityWndClass';
      if (!game) {
        const out = Buffer.alloc(8);
        if (!token(proc, 8, out)) return;
        const h = out.readBigUInt64LE();
        try {
          if (!info(h, 20, buf, 4, bytes) || buf.readUInt32LE()) return;
        } finally {
          close(h);
        }
      }
      const state = probeWindowsProcess(pid),
        dpi = dpiFor(id);
      if (state.status !== 'alive' || !dpi || !rect(id, buf)) return;
      return {
        id,
        game,
        canvas: /^(UnityWndClass|UnrealWindow|SDL_app|GLFW30)$/i.test(cls),
        pid,
        start: state.creationFileTime,
        exe,
        title,
        ...(desktop && minimized(id) ? { minimized: true } : {}),
        label: basename(exe) + ' · ' + title,
        geometry: buf.toString('hex', 0, 16),
        dpi,
      };
    } finally {
      close(koffi.address(proc));
    }
  }
  function verify(target: WindowTarget) {
    const current = inspect(target.id);
    if (!current || JSON.stringify(current) !== JSON.stringify(target))
      throw Error('窗口、权限或位置已改变');
  }
  return {
    inspect,
    // DWMWA_EXTENDED_FRAME_BOUNDS omits the invisible resize margins in
    // GetWindowRect. Use this only to paint the visible edge, never for input.
    frameBounds(id: number) {
      const r = Buffer.alloc(16);
      if (windowAttribute(id, 9, r, r.length) !== 0) return area(id);
      const x = r.readInt32LE(),
        y = r.readInt32LE(4);
      return { x, y, width: r.readInt32LE(8) - x, height: r.readInt32LE(12) - y };
    },
    normalDesktop,
    desktopBounds(): DesktopBounds {
      return { x: metric(76), y: metric(77), width: metric(78), height: metric(79) };
    },
    desktopWindows() {
      const windows: WindowTarget[] = [],
        masks: DesktopBounds[] = [];
      const visited = new Set<number>();
      for (
        let id = Number(top(0));
        id && !visited.has(id) && visited.size < 4096;
        id = Number(next(id, 2))
      ) {
        visited.add(id);
        const t = inspect(id, true, masks);
        if (t && t.title.trim() && enabled(id)) windows.push(t);
      }
      return { windows, masks };
    },
    foregroundId: () => Number(foreground()),
    atPoint(x: number, y: number) {
      if (!monitor(packed(x, y).readBigUInt64LE(), 0)) return;
      const hit = Number(pointWindow(packed(x, y).readBigUInt64LE()));
      if (!hit) return;
      const target = inspect(Number(root(hit, 2)), true);
      const owner = Buffer.alloc(4);
      if (!target || !pidFor(hit, owner) || owner.readUInt32LE() !== target.pid) return;
      return target;
    },
    activeInput() {
      const id = Number(foreground());
      const target = inspect(id, true),
        data = Buffer.alloc(72);
      data.writeUInt32LE(data.length);
      if (!target || !gui(0, data) || Number(data.readBigUInt64LE(8)) !== id) return;
      const focused = Number(data.readBigUInt64LE(16)),
        owner = Buffer.alloc(4);
      if (
        !focused ||
        !pidFor(focused, owner) ||
        owner.readUInt32LE() !== target.pid ||
        Number(root(focused, 2)) !== id
      )
        return;
      return { target, focused };
    },
    activate(target: WindowTarget) {
      const t = inspect(target.id, true);
      if (
        !t ||
        t.pid !== target.pid ||
        t.start !== target.start ||
        t.exe !== target.exe ||
        !enabled(t.id)
      )
        return false;
      if (minimized(t.id)) restore(t.id, 9);
      if (Number(foreground()) === t.id || activate(t.id)) return true;
      // During a user-requested switch the minimized host may have no recent input.
      // Keep the pointer stationary. No buttons, keys or system settings are changed.
      const stationary = Buffer.alloc(40);
      stationary.writeUInt32LE(1, 20);
      if (!pointerInput(1, stationary, 40)) return false;
      return !!activate(t.id);
    },
    list() {
      const result: WindowTarget[] = [];
      const visited = new Set<number>();
      for (
        let id = Number(top(0));
        id && !visited.has(id) && visited.size < 2048;
        id = Number(next(id, 2))
      ) {
        visited.add(id);
        const win = inspect(id);
        if (win) result.push(win);
      }
      return result;
    },
    verify,
    validateFrame(
      target: WindowTarget,
      bounds: { x: number; y: number; width: number; height: number },
    ) {
      const { x, y, width, height } = bounds;
      const right = x + width - 1,
        bottom = y + height - 1;
      const rect = Buffer.from(target.geometry, 'hex');
      const first = monitor(packed(x, y).readBigUInt64LE(), 0);
      if (
        !first ||
        first !== monitor(packed(right, bottom).readBigUInt64LE(), 0) ||
        x < rect.readInt32LE(0) ||
        y < rect.readInt32LE(4) ||
        right >= rect.readInt32LE(8) ||
        bottom >= rect.readInt32LE(12)
      )
        throw Error('画面跨屏或未定位到完整窗口');
    },
    // DSH scroll uses the global pointer. Deliver WM_MOUSEWHEEL only to a child of this HWND.
    scroll(target: WindowTarget, x: number, y: number, lines: number) {
      verify(target);
      if (
        ![x, y].every((v) => Number.isInteger(v) && v >= -32768 && v <= 32767) ||
        !Number.isInteger(lines) ||
        !lines ||
        Math.abs(lines) > 10
      )
        throw Error('滚动参数无效');
      const owner = Buffer.alloc(4);
      const area = Buffer.alloc(16);
      const contains = (id: number) => {
        if (!rect(id, area)) throw Error('无法定位滚动对象');
        return (
          x >= area.readInt32LE(0) &&
          x < area.readInt32LE(8) &&
          y >= area.readInt32LE(4) &&
          y < area.readInt32LE(12)
        );
      };
      let child = target.id;
      let budget = 800;
      for (let depth = 0; depth < 24; depth++) {
        if (
          !pidFor(child, owner) ||
          owner.readUInt32LE() !== target.pid ||
          Number(root(child, 2)) !== target.id ||
          !visible(child) ||
          !enabled(child) ||
          !contains(child)
        )
          throw Error('滚动对象无效');
        // Enumerate the target's own children in z order. Never hit-test the desktop.
        let match = 0;
        for (let id = Number(next(child, 5)); id; id = Number(next(id, 2))) {
          if (--budget < 0) throw Error('滚动对象过多');
          if (visible(id) && contains(id)) {
            match = id;
            break;
          }
        }
        if (!match) {
          const pos = (x & 0xffff) | (y << 16);
          const wheel = ((-lines * 120) << 16) >>> 0;
          if (!post(child, 0x020a, wheel, pos)) throw Error('滚动无法投递');
          return;
        }
        child = match;
      }
      throw Error('滚动对象层级超限');
    },
    foreground(target: WindowTarget) {
      return Number(foreground()) === target.id;
    },
    inputTick() {
      const input = Buffer.alloc(8);
      input.writeUInt32LE(8);
      if (!last(input)) throw Error('无法核实输入');
      return input.readUInt32LE(4);
    },
    pointer() {
      const p = Buffer.alloc(8);
      if (!cursor(p)) throw Error('无法核实鼠标位置');
      return p.toString('hex');
    },
    held(allowConfirm = false) {
      for (let code = 1; code <= 254; code++) {
        if (allowConfirm && [16, 17, 18, 119, 160, 161, 162, 163, 164, 165].includes(code))
          continue;
        if (pressed(code) & 0x8000) return true;
      }
      return false;
    },
    guard(target: WindowTarget, point?: { x: number; y: number }) {
      verify(target);
      if (Number(foreground()) !== target.id) throw Error('目标窗口不在前台');
      if (!point) {
        // GUITHREADINFO on x64: flags at 4, hwndActive at 8, hwndFocus at 16.
        const info = Buffer.alloc(72);
        info.writeUInt32LE(info.length);
        if (
          !gui(0, info) ||
          info.readUInt32LE(4) & 0x1e ||
          Number(info.readBigUInt64LE(8)) !== target.id
        )
          throw Error('前台输入线程未就绪');
        const focused = Number(info.readBigUInt64LE(16));
        const pid = Buffer.alloc(4);
        if (
          !focused ||
          !pidFor(focused, pid) ||
          pid.readUInt32LE() !== target.pid ||
          Number(root(focused, 2)) !== target.id ||
          !visible(focused) ||
          !enabled(focused)
        )
          throw Error('输入焦点不属于授权窗口');
      }
      if (point) {
        const { x, y } = point;
        const screenPoint = packed(x, y);
        const hit = Number(pointWindow(screenPoint.readBigUInt64LE()));
        const pid = Buffer.alloc(4);
        const area = Buffer.alloc(16);
        if (
          !hit ||
          !pidFor(hit, pid) ||
          pid.readUInt32LE() !== target.pid ||
          Number(root(hit, 2)) !== target.id ||
          !enabled(hit) ||
          !client(target.id, screenPoint) ||
          !clientRect(target.id, area) ||
          screenPoint.readInt32LE() < 0 ||
          screenPoint.readInt32LE() >= area.readInt32LE(8) ||
          screenPoint.readInt32LE(4) < 0 ||
          screenPoint.readInt32LE(4) >= area.readInt32LE(12)
        )
          throw Error('目标被遮挡或不在客户区');
      }
    },
    idle() {
      const input = Buffer.alloc(8);
      input.writeUInt32LE(8);
      return Boolean(last(input)) && (tick() - input.readUInt32LE(4)) >>> 0 > 650;
    },
  };
}
