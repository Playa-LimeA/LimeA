import { createRequire } from 'node:module';
import type { DesktopAct } from '../../shared/contracts/computer-use.ts';
import type { DesktopBounds } from './windows.ts';
import type { DesktopFrame } from './desktop-frame.ts';
import type { Point } from './visual.ts';
import { pointFor } from './observation.ts';

const keys: Record<string, number> = {
  enter: 13,
  escape: 27,
  ctrl: 17,
  shift: 16,
  alt: 18,
  win: 91,
  tab: 9,
  space: 32,
  backspace: 8,
  pageup: 33,
  pagedown: 34,
  end: 35,
  home: 36,
  left: 37,
  up: 38,
  right: 39,
  down: 40,
  delete: 46,
};
function keyRecord(vk: number, up: boolean, unicode?: number) {
  // Windows x64 INPUT is 40 bytes. Its aligned union starts at offset 8.
  const record = Buffer.alloc(40);
  record.writeUInt32LE(1);
  record.writeUInt16LE(vk, 8);
  if (unicode !== undefined) record.writeUInt16LE(unicode, 10);
  const extended = (vk >= 33 && vk <= 40) || vk === 46 || vk === 91;
  record.writeUInt32LE((up ? 2 : 0) | (unicode !== undefined ? 4 : 0) | (extended ? 1 : 0), 12);
  return record;
}
function mouse(flags: number, data = 0) {
  const record = Buffer.alloc(40);
  record.writeInt32LE(data, 16);
  record.writeUInt32LE(flags, 20);
  return record;
}
function move(p: Point, b: DesktopBounds) {
  const record = mouse(0xc001); // absolute, virtual desktop, move
  record.writeInt32LE(Math.floor(((p.x - b.x + 0.5) * 65536) / b.width), 8);
  record.writeInt32LE(Math.floor(((p.y - b.y + 0.5) * 65536) / b.height), 12);
  return record;
}
export function desktopPoint(frame: DesktopFrame, x?: number, y?: number) {
  if (x === undefined || y === undefined) return;
  const {
    bounds: b,
    data: { image },
  } = frame;
  const p = pointFor(x, y, image.width, image.height, b.width, b.height);
  return { x: b.x + p.x, y: b.y + p.y };
}
type Input = { record: Buffer; release?: Buffer; up?: boolean };
export function inputGroup(action: DesktopAct, frame: DesktopFrame) {
  const events: Input[] = [];
  const pair = (record: Buffer, release: Buffer) => {
    events.push({ record, release }, { record: release, up: true });
  };
  if (action.action === 'pressKey') {
    const chord = action.key!.split('+').map((key) => {
      const vk =
        keys[key] ??
        (/^f\d+$/.test(key) ? 111 + Number(key.slice(1)) : key.toUpperCase().charCodeAt(0));
      return { record: keyRecord(vk, false), release: keyRecord(vk, true) };
    });
    events.push(...chord, ...chord.reverse().map(({ release }) => ({ record: release, up: true })));
  } else if (action.action === 'setValue') {
    // Send UTF-16 code units without touching the user's clipboard.
    const text = action.text!;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      pair(keyRecord(0, false, c), keyRecord(0, true, c));
    }
  } else {
    const point = desktopPoint(frame, action.x, action.y);
    if (!point) throw Error('需要屏幕位置');
    events.push({ record: move(point, frame.bounds) });
    if (action.action === 'click') {
      const down = action.button === 'right' ? 8 : action.button === 'middle' ? 32 : 2;
      for (let i = 0; i < (action.count ?? 1); i++) pair(mouse(down), mouse(down * 2));
    } else if (action.action === 'scroll')
      events.push({ record: mouse(0x800, -120 * action.lines!) });
    else if (action.action === 'mouseMove') {
      const end = desktopPoint(frame, action.endX, action.endY);
      if (end) {
        events.push({ record: mouse(2), release: mouse(4) });
        for (let i = 1; i <= 12; i++)
          events.push({
            record: move(
              {
                x: Math.round(point.x + ((end.x - point.x) * i) / 12),
                y: Math.round(point.y + ((end.y - point.y) * i) / 12),
              },
              frame.bounds,
            ),
          });
        events.push({ record: mouse(4), up: true });
      }
    }
  }
  return events;
}
export function dispatchGroup(input: Input[], send: (bytes: Buffer) => number) {
  const count = send(Buffer.concat(input.map((i) => i.record)));
  if (count === input.length) return true;
  if (!count) return false;
  const pending: Buffer[] = [];
  for (const event of input.slice(0, count)) {
    if (event.up) pending.pop();
    if (event.release) pending.push(event.release);
  }
  if (pending.length) send(Buffer.concat(pending.reverse()));
  throw Error('部分输入结果待核对');
}
export function desktopInput() {
  const k = createRequire(import.meta.url)('koffi') as typeof import('koffi').default;
  const send = k.load('user32.dll').func('uint32_t SendInput(uint32_t,void*,int)');
  return (group: Input[]) => dispatchGroup(group, (bytes) => send(bytes.length / 40, bytes, 40));
}
