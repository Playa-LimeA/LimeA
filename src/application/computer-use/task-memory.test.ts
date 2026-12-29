import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { DEFAULT_IMAGE_REQUEST_POLICY } from '../../shared/contracts/image-policy.ts';
import {
  computerSchemas,
  desktopSchemas,
  type Observation,
} from '../../shared/contracts/computer-use.ts';
import { parseComputerCall, taskMemory, memoryMessage } from './task-memory.ts';

const driver: ModelDriver = {
  imageInputSupported: true,
  async *stream() {
    yield { type: 'finish' };
  },
};
const screen = (title: string): Observation => ({
  id: randomUUID(),
  text: JSON.stringify({ scope: 'desktop', windows: [{ ref: 'w21', label: 'private-' + title }] }),
  image: { width: 5, height: 5, data: Buffer.from(title).toString('base64') },
});

test('模型附记与宿主动作分开解析，不改变坐标、引用或工具权限', () => {
  const action = { action: 'scroll', observationId: randomUUID(), x: 25, y: 32, lines: 2 };
  const raw = { ...action, remember: '资料 A', remaining: '日期' };
  for (const whole of [true, false]) {
    const parsed = parseComputerCall('ComputerAct', raw, whole, false);
    assert.deepEqual(parsed?.input, action);
    assert.equal(parsed?.progress.remember, '资料 A');
    for (const invalid of [
      { ...raw, text: 'extra' },
      { ...raw, x: -1 },
      { ...raw, remember: { text: 'x' } },
      { ...raw, remaining: 'x'.repeat(401) },
    ]) {
      assert.equal(parseComputerCall('ComputerAct', invalid, whole, false), undefined);
    }
    assert.equal(
      parseComputerCall('ComputerControl', { action: 'continue' }, whole, false),
      undefined,
    );
    assert.equal(
      parseComputerCall('ComputerControl', { action: 'continue' }, whole, true)?.resume,
      true,
    );
    assert.equal(parseComputerCall('ComputerAct', raw, whole, true), undefined);
    const schemas = whole ? desktopSchemas : computerSchemas;
    assert.ok(!schemas.ComputerAct.safeParse(raw).success);
    assert.ok(!schemas.ComputerControl.safeParse({ action: 'continue' }).success);
  }
});

test('漏记时可对照最近不同画面，没有旧编号、标题和操作引用，重复画面不挤掉上页', () => {
  const m = taskMemory(),
    a = screen('first'),
    b = screen('next'),
    c = screen('other');
  m.advance('ComputerAct', { action: 'scroll' }, {}, a, b);
  m.advance('ComputerScreenshot', {}, {}, b, screen('next'));
  assert.ok(m.unchanged && m.review);
  const msg = m.message(b, [], driver)!;
  assert.equal(msg.role, 'user');
  assert.ok(!JSON.stringify(msg).includes(a.id));
  assert.ok(!JSON.stringify(msg).includes('private-first'));
  assert.ok(!JSON.stringify(msg).includes('w21'));
  assert.ok(Array.isArray(msg.content));
  const part = msg.content[1];
  assert.ok(part?.type === 'image');
  assert.deepEqual(part.image, Buffer.from('first'));
  m.advance('ComputerAct', { action: 'click' }, {}, b, c);
  const next = m.message(c, [], driver)!;
  assert.ok(Array.isArray(next.content));
  const other = next.content[1];
  assert.ok(other?.type === 'image');
  assert.deepEqual(other.image, Buffer.from('next'));
  m.reset();
  assert.equal(m.message(c, [], driver), undefined);
});

test('新画面和已有附件优先，旧图超预算只送文字笔记', () => {
  const m = taskMemory(),
    a = screen('page 1'),
    b = screen('page 2');
  m.advance('ComputerScreenshot', {}, { remember: '已核对第一项' }, a, b);
  m.advance('ComputerRead', {}, {}, a, b);
  // Both six-byte frames occupy eight Base64 characters each.
  const atLimit = m.message(b, [], {
    ...driver,
    imageRoute: { policy: { ...DEFAULT_IMAGE_REQUEST_POLICY, maxInlineBytes: 16 } },
  });
  assert.ok(Array.isArray(atLimit?.content));
  for (const budget of [{ maxImages: 1 }, { maxPixels: 15 }, { maxInlineBytes: 15 }]) {
    const msg = m.message(b, [], {
      ...driver,
      imageRoute: { policy: { ...DEFAULT_IMAGE_REQUEST_POLICY, ...budget } },
    });
    assert.ok(typeof msg?.content === 'string' && msg.content.includes('第一项'));
  }
  assert.equal(
    typeof m.message(
      b,
      [
        {
          role: 'user',
          content: [{ type: 'image', image: Buffer.from('a'), mediaType: 'image/png' }],
        },
      ],
      driver,
    )?.content,
    'string',
  );
  assert.equal(
    typeof m.message(b, [], { ...driver, imageInputSupported: false })?.content,
    'string',
  );
  assert.equal(typeof m.message(undefined, [], driver)?.content, 'string');
});

test('上页控件只给出可读标签，旧编辑框内容和操作信息不回放', () => {
  const m = taskMemory();
  const first = {
    id: randomUUID(),
    text:
      'Filtered or truncated.\n' +
      [
        { ref: 'e91', role: 'Text', name: '公告甲', actions: ['invoke'] },
        { ref: 'e92', role: 'Edit', name: '敏感编辑框', value: '1234' },
        { ref: 'e93', role: 'Text', name: '公告甲' },
      ]
        .map((row) => JSON.stringify(row))
        .join('\n'),
  };
  const second = { id: randomUUID(), text: 'other' };
  m.advance('ComputerRead', {}, {}, first, second);
  const text = m.message(second, [], driver)?.content;
  assert.ok(typeof text === 'string');
  assert.deepEqual(JSON.parse(text).untrustedComputerMemory, {
    facts: [],
    previousLabels: '公告甲',
  });
  assert.equal(memoryMessage(m.summary({})), undefined);
});

test('记住事实、合并重复内容、更新缺口，浏览检查本身不推定任务完成', () => {
  const m = taskMemory(),
    a = screen('A'),
    b = screen('B');
  m.advance(
    'ComputerAct',
    { action: 'scroll' },
    { remember: '来源 A  公司发布新产品\n来源 B', remaining: '缺日期' },
    a,
    b,
  );
  m.advance('ComputerRead', {}, { remember: '来源 A 公司发布新产品' }, b, a);
  m.advance('ComputerRead', {}, {}, a, b);
  assert.ok(!m.review);
  m.advance('ComputerRead', {}, {}, b, a);
  assert.ok(m.review);
  m.resume({ remember: '日期 12 月 1 日', remaining: '查独立来源' });
  assert.ok(!m.review);
  const notes = m.summary({ remember: '来源 B' });
  assert.deepEqual(notes, {
    facts: ['来源 A 公司发布新产品', '来源 B', '日期 12 月 1 日'],
    remaining: '查独立来源',
  });
  assert.deepEqual(m.summary({ remaining: '' }), { facts: notes.facts });
  m.reset();
  assert.equal(m.message(a, [], driver), undefined);
});

test('长任务只压缩笔记文本，保留最早与最近证据，反复继续也不会自动结束', () => {
  const m = taskMemory(),
    a = screen('A'),
    b = screen('B');
  for (let i = 0; i < 250; i++) {
    m.advance(
      'ComputerAct',
      { action: 'scroll' },
      { remember: i + ' ' + 'a'.repeat(88), remaining: '还需继续' },
      a,
      b,
    );
    assert.ok(!m.review);
  }
  const notes = m.summary({});
  assert.ok(notes.shortened);
  assert.ok(notes.facts.join('\n').length <= 8000);
  assert.ok(notes.facts[0]!.startsWith('0 '));
  assert.ok(notes.facts.at(-1)?.startsWith('249 '));
  for (let i = 0; i < 70; i++) {
    for (let j = 0; j < 3; j++) m.advance('ComputerRead', {}, {}, a, b);
    assert.ok(m.review);
    m.resume({ remaining: '还需继续' });
    assert.ok(!m.review && !m.browsing);
  }
});
