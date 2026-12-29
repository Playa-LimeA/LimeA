import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';
import type { NativeWindow } from './native.ts';
import { sensitive } from './windows.ts';
import type { ComputerAct, Observation } from '../../shared/contracts/computer-use.ts';
import type { JsonValue } from '../../shared/contracts/json.ts';

type State = Awaited<ReturnType<NativeWindow['read']>>;
type Frame = Awaited<ReturnType<NativeWindow['screenshot']>>;
interface Element {
  id: string;
  ref: string;
  role: string;
  name: string;
  value: string;
  writable: boolean;
  invoke: boolean;
  focused: boolean;
  box: number[];
}
const submit =
  /发送|保存|提交|删除|确认|同意|覆盖|购买|支付|安装|运行|执行|导出|共享|上传|转账|授权|永久|退出|关闭|send|save|submit|delete|confirm|agree|replace|purchase|install|execute|export|share|upload|transfer|remove|launch|close|\bOK\b|apply/i;
const clean = (s: string, limit = 180) => s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, limit);
export function parseControls(tree: string) {
  if (sensitive.test(tree) || tree.length > 512000) throw Error('敏感窗口或内容超限，已停止观察');
  const controls: Element[] = [];
  for (const row of tree.split('\n')) {
    const m = /^\s*- \[([0-9/-]+)\] ([A-Za-z]+)(.*)$/.exec(row);
    if (
      !m ||
      !m[1] ||
      !m[2] ||
      !m[3] ||
      /offscreen=true|visible=false|automationId="(?:Close|Minimize|Maximize|TitleBar|Restore)"|disabled=true|enabled=false/i.test(
        row,
      )
    )
      continue;
    const body = m[3];
    const meta = body.replace(/"(?:\\.|[^"\\])*"/g, '');
    if (/\b(?:offscreen|disabled)(?:=true)?(?=\s|$)/i.test(meta)) continue;
    const box = /bounds=\[(-?\d+),(-?\d+),(\d+),(\d+)\]/.exec(meta)?.slice(1).map(Number);
    if (!box || !box[2] || !box[3]) continue;
    const text = /(?:^|\s)("(?:\\.|[^"\\])*")(?: = ("(?:\\.|[^"\\])*"))?/.exec(body);
    if (!text?.[1]) continue;
    const name = clean(JSON.parse(text[1])),
      // Keep one character past the 500-character write limit so a longer prefix never verifies.
      value = text[2] ? clean(JSON.parse(text[2]), 501) : '';
    if (!name && !value) continue;
    controls.push({
      id: m[1],
      ref: 'e' + (controls.length + 1),
      role: m[2],
      name,
      value,
      box,
      focused: /\bfocused(?:=true)?(?=\s|$)/.test(meta),
      invoke: m[2] === 'Button' && /patterns=\[[^\]]*"Invoke"/.test(body),
      writable:
        m[2] === 'Edit' && /\bvalueWritable=true\b/.test(meta) && !/\bmultiline=true\b/i.test(meta),
    });
  }
  return controls;
}
async function prepareFrame(frame: Frame) {
  if (
    frame.pixelWidth * frame.pixelHeight > 16000000 ||
    frame.data.length > 24000000 ||
    frame.bounds.width !== frame.pixelWidth ||
    frame.bounds.height !== frame.pixelHeight
  )
    throw Error('图片尺寸不可用');
  const source = Buffer.from(frame.data, 'base64');
  const image = sharp(source, { limitInputPixels: 16000000 });
  const meta = await image.metadata();
  if (meta.format !== 'png' || meta.width !== frame.pixelWidth || meta.height !== frame.pixelHeight)
    throw Error('图片尺寸与窗口不符');
  const stats = await image.clone().resize(120, 120, { fit: 'inside' }).png().toBuffer();
  if ((await sharp(stats).stats()).channels.every((c) => c.stdev < 2)) throw Error('画面为空');
  const scaled = await image
    .resize({ width: 1440, height: 1200, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  if (scaled.data.length > 3000000) throw Error('图片超过预算');
  return {
    width: scaled.info.width,
    height: scaled.info.height,
    data: scaled.data.toString('base64'),
  };
}
export function pointFor(
  x: number,
  y: number,
  width: number,
  height: number,
  originalWidth: number,
  originalHeight: number,
) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height)
    throw Error('坐标越界');
  return {
    x: Math.floor(((x + 0.5) * originalWidth) / width),
    y: Math.floor(((y + 0.5) * originalHeight) / height),
  };
}
export async function observation(
  state: State,
  frame?: Frame,
  filters: { keyword?: string | undefined; role?: string | undefined } = {},
) {
  const all = parseControls(state.tree);
  const image = frame ? await prepareFrame(frame) : undefined;
  const shown: Element[] = [];
  let text = '';
  for (const el of all) {
    if (filters.role && el.role.toLowerCase() !== filters.role.toLowerCase()) continue;
    if (filters.keyword && !(el.name + ' ' + el.value).includes(filters.keyword)) continue;
    const line = JSON.stringify({
      ref: el.ref,
      role: el.role,
      name: el.name,
      value: el.value,
      actions: [
        ...(el.writable ? ['setValue'] : []),
        ...(el.invoke ? ['invoke'] : []),
        ...(el.focused && el.role === 'Edit' ? ['pressKey'] : []),
      ],
    });
    if (text.length + line.length > 12000) break;
    text += line + '\n';
    shown.push(el);
  }
  const incomplete = state.truncated || state.hasUnreadableElements;
  const data: Observation = {
    id: randomUUID(),
    text: (incomplete || shown.length < all.length ? 'Filtered or truncated.\n' : '') + text,
    ...(image ? { image } : {}),
  };
  const controls = createHash('sha256')
    .update(JSON.stringify([state.windowId, state.tree, state.focusedWindowId]))
    .digest('hex');
  return {
    data,
    all,
    shown,
    at: Date.now(),
    incomplete,
    snapshotId: state.snapshotId,
    windowId: state.windowId,
    focused: state.focusedWindowId === state.windowId,
    controlSignature: controls,
    signature: frame
      ? createHash('sha256')
          .update(controls)
          .update(JSON.stringify(frame.bounds))
          .update(frame.data)
          .digest('hex')
      : controls,
    bounds: frame?.bounds,
  };
}
export type Snapshot = Awaited<ReturnType<typeof observation>>;
export function prepareAction(input: ComputerAct, s: Snapshot) {
  if (input.observationId !== s.data.id || Date.now() - s.at > 60000 || s.incomplete)
    throw Error('观察已过期或不完整');
  let el = s.shown.find((e) => e.ref === input.ref);
  let args: Record<string, JsonValue>;
  let description: string,
    review = false,
    automatic = false;
  if (input.action === 'click' || input.action === 'scroll') {
    const img = s.data.image,
      b = s.bounds;
    if (!img || !b) throw Error('需要本次窗口截图');
    const point = pointFor(input.x!, input.y!, img.width, img.height, b.width, b.height);
    const x = b.x + point.x,
      y = b.y + point.y;
    const hits = s.all.filter(
      ({ box: [l, t, w, h], role }) =>
        role !== 'Window' && x >= l! && x < l! + w! && y >= t! && y < t! + h!,
    );
    el = hits.at(-1);
    args = { ...point };
    if (input.action === 'click') {
      if (
        !el ||
        !['Button', 'ListItem', 'TabItem', 'CheckBox', 'RadioButton', 'Edit'].includes(el.role) ||
        !el.name
      )
        throw Error('无法核实点击对象，请接管');
      description = '单击 ' + el.role + ' “' + el.name + '” (' + input.x + ', ' + input.y + ')';
      review = true;
    } else {
      description = (input.lines! > 0 ? '向下' : '向上') + '滚动 ' + Math.abs(input.lines!) + ' 格';
      automatic =
        !!el &&
        ['Document', 'List', 'Tree', 'ScrollBar'].includes(el.role) &&
        hits.every((h) =>
          ['Document', 'List', 'Tree', 'ScrollBar', 'Pane', 'Group'].includes(h.role),
        );
    }
  } else {
    if (!el || !el.name) throw Error('控件不可用');
    args = { snapshotId: s.snapshotId, elementId: el.id };
    if (input.action === 'invoke' && el.invoke) {
      description = '点击按钮 “' + el.name + '”';
      review = true;
    } else if (input.action === 'setValue' && el.writable && !sensitive.test(input.text!)) {
      description = '将 “' + el.name + '” 设为 “' + input.text + '”\n应用可能自动保存。';
      args.value = input.text!;
      // Ordinary Edit fields may auto-save, including fields labelled as drafts.
    } else if (
      input.action === 'pressKey' &&
      ['left', 'right', 'up', 'down', 'home', 'end'].includes(input.key!) &&
      s.focused &&
      el.focused &&
      el.role === 'Edit'
    ) {
      args = { key: input.key! };
      description = '在 “' + el.name + '” 按 ' + input.key;
    } else throw Error('控件类型、焦点或操作不受支持');
  }
  if (el && submit.test(el.name)) throw Error('提交或高影响操作请用户接管');
  return { args, description, review, automatic };
}
