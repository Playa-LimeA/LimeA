import { BrowserWindow, globalShortcut, screen } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import type { Probe, VisualConfirm } from './visual.ts';
const shortcut = 'Ctrl+Alt+Shift+F8';
export function visualConfirmation(probe: Probe): VisualConfirm {
  return async (description, point, target, signal, approve) => {
    signal.throwIfAborted();
    probe.guard(target, point);
    const geometry = Buffer.from(target.geometry, 'hex');
    const center = screen.screenToDipPoint(
      point ?? { x: geometry.readInt32LE() + 160, y: geometry.readInt32LE(4) + 60 },
    );
    const area = screen.getDisplayNearestPoint(center).bounds;
    const x = Math.max(area.x, Math.min(center.x - 164, area.x + area.width - 328));
    const y = center.y + 94 < area.y + area.height ? center.y + 20 : center.y - 94;
    const boxes: BrowserWindow[] = [];
    const overlay = async (
      left: number,
      top: number,
      width: number,
      height: number,
      body: string,
    ) => {
      const win = new BrowserWindow({
        x: left,
        y: top,
        width,
        height,
        frame: false,
        show: false,
        transparent: true,
        focusable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        hasShadow: false,
        resizable: false,
        webPreferences: {
          partition: 'limea-computer-indicator',
          nodeIntegration: false,
          sandbox: true,
          contextIsolation: true,
          javascript: false,
        },
      });
      boxes.push(win);
      win.setIgnoreMouseEvents(true);
      win.setAlwaysOnTop(true, 'screen-saver');
      const html =
        '<meta charset="utf-8"><title>LimeA Confirmation</title><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;;style-src &apos;unsafe-inline&apos;"><body style="margin:0;overflow:hidden;font:14px system-ui;color:white">' +
        body;
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      signal.throwIfAborted();
      win.showInactive();
    };
    let registered = false,
      accepted = false;
    const pointer = probe.pointer();
    const deadline = Date.now() + 20000;
    try {
      // Only closed-enum key names and host-owned text can appear in this indicator.
      await overlay(
        x,
        y,
        328,
        74,
        '<div style="padding:11px 14px;border-radius:12px;background:#261e46;border:2px solid #ae97ff"><b>LimeA · ' +
          description +
          '</b><div style="margin-top:4px">Ctrl + Alt + Shift + F8 确认 · 等待则取消</div></div>',
      );
      if (point)
        await overlay(
          center.x - 13,
          center.y - 13,
          26,
          26,
          '<div style="border:3px solid #ff5c5c;box-shadow:inset 0 0 0 2px white;border-radius:50%;width:20px;height:20px"></div>',
        );
      if (approve) {
        if (pointer !== probe.pointer() || probe.held()) throw Error('检测到其他输入');
        return await approve();
      }
      registered = globalShortcut.register(shortcut, () => {
        accepted = true;
      });
      if (!registered) throw Error('确认快捷键不可用');
      while (true) {
        signal.throwIfAborted();
        if (
          Date.now() > deadline ||
          !probe.foreground(target) ||
          probe.pointer() !== pointer ||
          probe.held(true)
        )
          throw Error('确认已失效');
        if (accepted && !probe.held()) return probe.inputTick();
        await delay(30, undefined, { signal });
      }
    } finally {
      if (registered) globalShortcut.unregister(shortcut);
      for (const box of boxes) if (!box.isDestroyed()) box.destroy();
    }
  };
}
