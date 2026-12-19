export const postSvgGuide =
  'svg 最多 4000 字，根为 <svg viewBox="0 0 960 540">（竖图可换成 720 960）。直接放 rect、circle、ellipse、line、polygon、polyline、path 和纯文字 text，最多 64 个。可用 fill/stroke 十六进制颜色或 none、stroke-width、opacity、font-size、font-weight、text-anchor。用数字坐标，禁止分组、样式、外链、脚本和嵌入资源。';

const namespace = 'http://www.w3.org/2000/svg';
const coordinates = new Map([
  ['rect', ['x', 'y', 'width', 'height', 'rx', 'ry']],
  ['circle', ['cx', 'cy', 'r']],
  ['ellipse', ['cx', 'cy', 'rx', 'ry']],
  ['line', ['x1', 'x2', 'y1', 'y2']],
  ['text', ['x', 'y']],
  ['polygon', []],
  ['polyline', []],
  ['path', []],
]);

// 只消费完整的带引号属性。重复、未知或剩余的语法均使整张图失效。
function attributes(raw: string) {
  const result = new Map<string, string>();
  while (raw.trim()) {
    const pair = /^\s+([A-Za-z0-9-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(raw);
    if (!pair || result.has(pair[1]!)) return;
    result.set(pair[1]!, pair[2] ?? pair[3]!);
    raw = raw.slice(pair[0].length);
  }
  return result;
}

function scalar(value = '') {
  const n = Number(value);
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value) && Math.abs(n) <= 4096 ? n : NaN;
}

function numbers(value: string) {
  return value
    .trim()
    .split(/\s*,\s*|\s+/)
    .map(scalar);
}

function viewport(raw: string) {
  const attrs = attributes(raw);
  if (!attrs) return;
  for (const [key, value] of attrs) {
    if (key === 'xmlns' && value === namespace) continue;
    if ((key === 'width' || key === 'height') && scalar(value) >= 1) continue;
    if (key !== 'viewBox') return;
  }
  const box = attrs.get('viewBox') ?? `0 0 ${attrs.get('width')} ${attrs.get('height')}`;
  const [x, y, w, h, extra] = numbers(box);
  if (x !== 0 || y !== 0 || extra !== undefined || !w || !h || w < 1 || h < 1) return;
  if (w / h < 0.25 || w / h > 4) return;
  return `0 0 ${w} ${h}`;
}

const pathArity = { m: 2, l: 2, h: 1, v: 1, q: 4, t: 2, c: 6, s: 4, a: 7, z: 0 };
function validPath(d: string) {
  if (!/^[Mm]/.test(d)) return false;
  while (d) {
    const part = /^([mlhvqtcsaz])([\d.,+\s-]*)/i.exec(d);
    if (!part) return false;
    const cmd = part[1]!.toLowerCase();
    const count = pathArity[cmd as keyof typeof pathArity];
    const args = part[2]!.trim();
    if (count === 0) {
      if (args) return false;
    } else {
      const values = numbers(args.replace(/(\d)([+-])/g, '$1 $2'));
      if (values.length % count || !values.every(Number.isFinite)) return false;
      if (cmd === 'a') {
        for (let i = 0; i < values.length; i += count) {
          if (![0, 1].includes(values[i + 3]!) || ![0, 1].includes(values[i + 4]!)) return false;
        }
      }
    }
    d = d.slice(part[0].length);
  }
  return true;
}

function allowed(tag: string, key: string, value: string) {
  if (key === 'fill' || key === 'stroke')
    return /^(?:none|black|white|red|green|blue|transparent|#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8}))$/i.test(
      value,
    );
  if (key === 'stroke-linecap') return ['butt', 'round', 'square'].includes(value);
  if (key === 'stroke-linejoin') return ['miter', 'round', 'bevel'].includes(value);
  if (key === 'd' && tag === 'path') return validPath(value);
  if (key === 'points' && (tag === 'polygon' || tag === 'polyline')) {
    const points = numbers(value);
    return (
      points.length >= (tag === 'polygon' ? 6 : 4) &&
      points.length % 2 === 0 &&
      points.every(Number.isFinite)
    );
  }
  const n = scalar(value);
  if (key === 'stroke-width') return n >= 0 && n <= 64;
  if (['opacity', 'fill-opacity', 'stroke-opacity'].includes(key)) return n >= 0 && n <= 1;
  if (tag === 'text') {
    if (key === 'text-anchor') return ['start', 'middle', 'end'].includes(value);
    if (key === 'font-size') return n > 0 && n <= 256;
    if (key === 'font-weight') return /^(?:normal|bold|[1-9]00)$/.test(value);
  }
  if (!coordinates.get(tag)?.includes(key)) return false;
  return ['width', 'height', 'r', 'rx', 'ry'].includes(key) ? n >= 0 : Number.isFinite(n);
}

// 主进程和渲染进程使用同一套静态图形子集。按白名单重新构造，绝不把原始标记插入页面。
export function sanitizePostSvg(raw: string): string | undefined {
  if (raw.length > 4000 || /\p{Cs}|\p{Cc}|\uFFFE|\uFFFF/u.test(raw.replace(/[\r\t\n]/g, '')))
    return;
  const root = /^<svg(\s[^<>]*)>([\s\S]*)<\/svg>$/.exec(raw.trim());
  if (!root) return;
  const box = viewport(root[1]!);
  if (!box) return;
  let body = root[2]!.trim();
  const shapes: string[] = [];
  while (body) {
    const open = /^<([a-z]+)([^<>]*?)(\/?)>/.exec(body);
    if (!open || shapes.length >= 64) return;
    const tag = open[1]!;
    if (!coordinates.has(tag)) return;
    const attrs = attributes(open[2]!);
    if (!attrs) return;
    let shape = '<' + tag;
    for (const [key, value] of attrs) {
      if (!allowed(tag, key, value)) return;
      shape += ` ${key}="${value}"`;
    }
    body = body.slice(open[0].length);
    let text = '';
    if (!open[3]) {
      const close = '</' + tag + '>';
      const end = body.indexOf('<');
      if (end < 0 || !body.startsWith(close, end)) return;
      text = body.slice(0, end).trim();
      body = body.slice(end + close.length);
    }
    if (tag === 'text') {
      if (!text || /&(?!amp;|lt;|gt;|quot;|apos;)|\]\]>/.test(text)) return;
      shapes.push(shape + '>' + text + '</text>');
    } else {
      if (text) return;
      if (tag === 'path' && !attrs.has('d')) return;
      if ((tag === 'polygon' || tag === 'polyline') && !attrs.has('points')) return;
      if (tag === 'rect' && !(scalar(attrs.get('width')) > 0 && scalar(attrs.get('height')) > 0))
        return;
      if (tag === 'circle' && !(scalar(attrs.get('r')) > 0)) return;
      if (tag === 'ellipse' && !(scalar(attrs.get('rx')) > 0 && scalar(attrs.get('ry')) > 0))
        return;
      shapes.push(shape + '/>');
    }
    body = body.trimStart();
  }
  const safe = `<svg xmlns="${namespace}" viewBox="${box}">${shapes.join('')}</svg>`;
  if (shapes.length && safe.length <= 4000) return safe;
}
