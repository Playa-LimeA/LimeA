import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizePostSvg } from './post-svg.ts';

const frame = (body: string) => `<svg viewBox="0 0 960 540">${body}</svg>`;
const dot = '<circle cx="12" cy="12" r="8" fill="#fee"/>';

test('发帖静态矢量图支持横版、竖版、纯文字与路径，重建结果可重复验证', () => {
  const poster = frame(`
    <rect width="960" height="540" fill="#243eef" rx="12"></rect>
    ${dot}
    <line x1="25" y1="270" x2="100" y2="270" stroke="#fff" stroke-width="4" stroke-linecap="round"/>
    <path d="M10 12L10 30Q22 55 35 30l2-6z" opacity=".5" fill="#fff8"/>
    <polygon points="100,30 110,80 90,80" fill="#ff000080"/>
    <polyline points="1 2 3 4" stroke="red" fill="none"/>
    <text x='480' y='270' font-size="52" font-weight="700" text-anchor="middle" fill="white">鲸鲸 &amp; 朋友 🌊</text>
  `);
  const portrait =
    '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="960"><ellipse rx="45" ry="90"/></svg>';
  for (const image of [poster, portrait]) {
    const safe = sanitizePostSvg(image);
    assert.ok(safe);
    assert.match(safe, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox=/);
    assert.equal(sanitizePostSvg(safe), safe);
  }
  assert.match(sanitizePostSvg(poster)!, /<text x="480".*>鲸鲸 &amp; 朋友 🌊<\/text>/);
  assert.match(sanitizePostSvg(portrait)!, /viewBox="0 0 720 960"/);
});

test('发帖矢量图拒绝外链、脚本、样式、动态资源、非法标记和属性注入', () => {
  for (const shape of [
    '<script>alert(1)</script>',
    '<foreignObject><iframe/></foreignObject>',
    '<image href="https://example.org/1"/>',
    '<use href="#copy"/>',
    '<animate attributeName="fill"/>',
    '<style>* { display:none }</style>',
    '<circle r="5" style="fill:red"/>',
    '<circle r="5" onload="alert(1)"/>',
    '<circle r="5" stroke="url(https://example.org/)"/>',
    '<path d="M1 2Z" fill="url(#x)"/>',
    '<circle r="5" fill=\'red" onclick="go()\'/>',
    '<circle r="1" r="2"/>',
    '<circle r="1"class="foo"/>',
    '<circle r="5"><animate/></circle>',
    '<text>自带<tspan>标记</tspan></text>',
    '<text>非法实体 &x;</text>',
    '<text>坏字符 \u0000</text>',
    '<text>坏编码 \ud800</text>',
    '<!-- comment -->',
    '<!DOCTYPE svg>',
    '<?xml-stylesheet href="https://example.org/x"?>',
    '<ellipse cx="1" cy="1">',
  ]) {
    assert.equal(sanitizePostSvg(frame(dot + shape)), undefined, shape);
  }
  for (const root of [
    frame(dot).replace('<svg ', '<svg xmlns="https://example.org/" '),
    frame(dot).replace('<svg ', '<svg onload="go()" '),
    frame(dot) + frame(dot),
    '<!DOCTYPE svg>' + frame(dot),
  ])
    assert.equal(sanitizePostSvg(root), undefined);
});

test('发帖矢量图限制尺寸、图形数和存档长度', () => {
  assert.ok(sanitizePostSvg(frame(dot.repeat(64))));
  for (const image of [
    frame(''),
    frame('<rect/>'),
    frame('<line x1="1e99"/>'),
    frame('<text font-size="99999">测试</text>'),
    frame('<path d="M0 0 L10"/>'),
    frame('<polygon points="10 12 20 12"/>'),
    frame('<path d="M0 0H20000"/>'),
    frame(dot).replace('960 540', '960 0'),
    frame(dot).replace('960 540', '4096 12'),
    frame(dot.repeat(65)),
    frame('<text>' + '文'.repeat(4000) + '</text>'),
    frame('<text>' + '文'.repeat(3940) + '</text>'),
  ])
    assert.equal(sanitizePostSvg(image), undefined);
});
