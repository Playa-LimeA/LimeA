import { createElement } from 'react';

const coordinates = {
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  line: ['x1', 'x2', 'y1', 'y2'],
  text: ['x', 'y'],
};

function scalar(value: string) {
  const n = Number(value);
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value) && Math.abs(n) <= 4096 ? n : NaN;
}

function shape(el: Element, key: number) {
  const tag = el.tagName;
  if (tag !== 'rect' && tag !== 'circle' && tag !== 'line' && tag !== 'text') return null;
  if (el.childElementCount || (tag !== 'text' && el.textContent?.trim())) return null;

  const attrs: Record<string, number | string> = {};
  for (const { name, value } of el.attributes) {
    if (name === 'fill' || name === 'stroke') {
      if (!/^(?:none|#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8}))$/i.test(value)) return null;
      attrs[name] = value;
    } else if (tag === 'text' && name === 'text-anchor') {
      if (!['start', 'middle', 'end'].includes(value)) return null;
      attrs.textAnchor = value;
    } else {
      const n = scalar(value);
      if (!Number.isFinite(n)) return null;
      if (name === 'stroke-width' && n >= 0 && n <= 64) attrs.strokeWidth = n;
      else if (tag === 'text' && name === 'font-size' && n > 0 && n <= 128) attrs.fontSize = n;
      else if (coordinates[tag].includes(name)) {
        if (n < 0 && ['width', 'height', 'r', 'rx', 'ry'].includes(name)) return null;
        attrs[name] = n;
      } else return null;
    }
  }
  return createElement(tag, { key, ...attrs }, tag === 'text' ? el.textContent : null);
}

function figure(source: string) {
  // 先拒绝声明、实体和未知标签。仅在独立 XML 文档读取数值与文字，绝不挂载原节点。
  if (typeof DOMParser === 'undefined' || source.length > 2000) return null;
  if (/&|<(?!\/?(?:svg|rect|circle|line|text)(?:\s|\/?>))/.test(source)) return null;
  const root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
  if (root.tagName !== 'svg' || !root.childElementCount || root.childElementCount > 48) return null;
  for (const { name, value } of root.attributes) {
    if (name === 'xmlns' && value === 'http://www.w3.org/2000/svg') continue;
    if (name !== 'viewBox' && name !== 'aria-label') return null;
  }
  const box = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(scalar);
  if (box?.length !== 4 || !box.every(Number.isFinite)) return null;
  const width = box[2]!;
  const height = box[3]!;
  if (width < 1 || height < 1 || width / height < 0.5 || width / height > 12) return null;
  if (
    [...root.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    )
  )
    return null;
  const shapes = [...root.children].map(shape);
  if (shapes.includes(null)) return null;
  const label = root.getAttribute('aria-label')?.trim();
  return (
    <svg
      className="lw-brief-figure"
      viewBox={box.join(' ')}
      role="img"
      aria-label={label}
      aria-hidden={!label}
    >
      {shapes}
    </svg>
  );
}

export function BriefFigure({ source }: { source: string }) {
  return (
    figure(source) ?? (
      <pre>
        <code>{source}</code>
      </pre>
    )
  );
}
