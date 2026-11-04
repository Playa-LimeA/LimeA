import assert from 'node:assert/strict';
import test from 'node:test';
import { formatBrowserInspection } from './browser-inspection.ts';
import { browserToolSchemas } from '../../shared/contracts/browser.ts';
import { parseToolResult } from '../../shared/contracts/tools/tool.ts';

const element = {
  ref: 'e1',
  role: 'button',
  name: 'Submit',
  tag: 'button',
  attributes: { id: 'submit' },
};
const box = { model: { border: [10, 20, 110, 20, 110, 60, 10, 60] } };
const rule = (selector: string, cssProperties: unknown[]) => ({
  rule: {
    selectorList: { text: selector },
    origin: 'regular',
    styleSheetId: 'sheet-1',
    style: { range: { startLine: 9 }, cssProperties },
    noisyProtocolMetadata: 'NOT-MODEL-CONTEXT',
  },
});
const property = (name: string, value = '1px') => ({ name, value });

test('default inspection selects meaningful properties regardless of protocol ordering and excludes detailed rules', () => {
  const data = {
    box,
    computed: {
      computedStyle: [
        ...Array.from({ length: 300 }, (_, i) => property(`--unused-${i}`)),
        property('width', '100px'),
        property('pointer-events', 'none'),
        property('font-size', '14px'),
      ],
    },
    matched: { matchedCSSRules: [rule('#submit', [property('--secret', 'NOT-MODEL-CONTEXT')])] },
  };
  const content = formatBrowserInspection(data, element, {});
  const result = JSON.parse(content);
  assert.deepEqual(
    result.computedStyle.map((p) => p.name),
    ['width', 'pointer-events', 'font-size'],
  );
  assert.deepEqual(result.box, { x: 10, y: 20, width: 100, height: 40 });
  assert.equal(result.omittedComputedProperties, 300);
  assert.equal(result.partial, true);
  assert.equal(result.section, 'summary');
  assert.ok(!content.includes('NOT-MODEL-CONTEXT'));
  assert.ok(Buffer.byteLength(content) < 2000);
});

test('computed inspection can retrieve a late custom property, report missing properties and page the selected entries', () => {
  const data = {
    box: null,
    matched: {},
    computed: {
      computedStyle: [
        ...Array.from({ length: 250 }, (_, i) => property(`--unused-${i}`)),
        property('--theme', 'lime'),
        property('color', 'rgb(1, 2, 3)'),
      ],
    },
  };
  const query = {
    section: 'computed' as const,
    properties: ['--theme', 'color', '--absent'],
    limit: 1,
  };
  const first = JSON.parse(formatBrowserInspection(data, element, query));
  const second = JSON.parse(
    formatBrowserInspection(data, element, { ...query, offset: first.page.nextOffset }),
  );
  assert.deepEqual(first.computedStyle, [property('--theme', 'lime')]);
  assert.deepEqual(second.computedStyle, [property('color', 'rgb(1, 2, 3)')]);
  assert.deepEqual(first.missingProperties, ['--absent']);
  assert.equal(second.page.nextOffset, null);
  assert.equal(first.box, null);
});

test('rule inspection keeps rule identity, importance, inline and inherited declarations while filtering by property', () => {
  const data = {
    box,
    computed: {},
    matched: {
      inlineStyle: { cssProperties: [property('color', 'red')] },
      matchedCSSRules: [
        rule('.target', [
          { ...property('color', 'green'), important: true },
          { ...property('color', 'invalid'), parsedOk: false },
          { ...property('color', 'disabled'), disabled: true },
          property('width'),
        ]),
      ],
      inherited: [
        {
          inlineStyle: { cssProperties: [property('color', 'blue')] },
          matchedCSSRules: [rule('body', [property('color', 'black')])],
        },
      ],
    },
  };
  const content = formatBrowserInspection(data, element, {
    section: 'rules',
    properties: ['color'],
    limit: 20,
  });
  const result = JSON.parse(content);
  assert.deepEqual(
    result.rules.map((r) => r.kind),
    ['inline', 'matched', 'inherited-inline', 'inherited'],
  );
  assert.deepEqual(result.rules[1].declarations, [
    { name: 'color', value: 'green', important: true },
  ]);
  assert.deepEqual(result.rules[1].source, { styleSheetId: 'sheet-1', line: 10, url: null });
  assert.equal(result.rules[3].ancestorDepth, 1);
  assert.ok(!content.includes('NOT-MODEL-CONTEXT'));
  assert.equal(result.page.total, 4);
});

test('dense multilingual rules are paged as whole records and remain valid within the persisted tool budget', () => {
  const data = {
    box,
    computed: {},
    matched: {
      matchedCSSRules: Array.from({ length: 45 }, (_, i) =>
        rule(`.target-${i}`, [
          property('content', '中文字\\"'.repeat(130)),
          property('color', 'green'),
        ]),
      ),
    },
  };
  let offset: number | null = 0;
  const seen: string[] = [];
  while (offset !== null) {
    const content = formatBrowserInspection(data, element, { section: 'rules', offset, limit: 20 });
    const result = JSON.parse(content);
    assert.equal(result.oversizedEntries.length, 0);
    assert.ok(result.rules.length > 0);
    parseToolResult('BrowserInspect', { type: 'browser', action: 'inspect', pageId: 'A', content });
    assert.ok(
      Buffer.byteLength(
        JSON.stringify({ type: 'browser', action: 'inspect', pageId: 'A', content }),
      ) < 30000,
    );
    seen.push(...result.rules.map((r) => r.selector));
    assert.ok(result.page.nextOffset === null || result.page.nextOffset > offset);
    offset = result.page.nextOffset;
  }
  assert.deepEqual(
    seen,
    Array.from({ length: 45 }, (_, i) => `.target-${i}`),
  );
});

test('oversized entries are explicitly reported without blocking later results or returning broken JSON', () => {
  const data = {
    box,
    computed: {},
    matched: {
      matchedCSSRules: [
        rule('.huge', [property('content', '中'.repeat(50000))]),
        rule('.small', [property('color')]),
      ],
    },
  };
  const result = JSON.parse(formatBrowserInspection(data, element, { section: 'rules' }));
  assert.deepEqual(result.oversizedEntries, [0]);
  assert.equal(result.rules[0].selector, '.small');
  assert.equal(result.page.nextOffset, null);
  assert.match(result.budgetNotice, /cannot be returned/);
});

test('inspection input remains compatible and rejects invalid queries before protocol access', () => {
  const input = { pageId: 'A', observationId: 'o1', ref: 'e1' };
  assert.deepEqual(browserToolSchemas.BrowserInspect.parse(input), input);
  for (const extra of [
    { section: 'raw' },
    { properties: [] },
    { properties: [17] },
    { offset: -1 },
    { limit: 21 },
  ])
    assert.equal(
      browserToolSchemas.BrowserInspect.safeParse({ ...input, ...extra }).success,
      false,
    );
});

test('property names are exact data lookups, including Unicode custom properties', () => {
  const input = browserToolSchemas.BrowserInspect.parse({
    pageId: 'A',
    observationId: 'o1',
    ref: 'e1',
    section: 'computed',
    properties: ['--主题颜色', 'color;alert(1)'],
  });
  const result = JSON.parse(
    formatBrowserInspection(
      { box: null, matched: {}, computed: { computedStyle: [property('--主题颜色', 'green')] } },
      element,
      input,
    ),
  );
  assert.deepEqual(result.computedStyle, [property('--主题颜色', 'green')]);
  assert.deepEqual(result.missingProperties, ['color;alert(1)']);
});

test('escaped identity and missing-property metadata stay bounded even without style entries', () => {
  const identity = {
    ...element,
    name: '\x01'.repeat(600),
    attributes: Object.fromEntries(
      ['id', 'class', 'role', 'type', 'name', 'aria-label'].map((key) => [key, '\x01'.repeat(300)]),
    ),
  };
  const properties = Array.from(
    { length: 32 },
    (_, i) => `--${String(i).padStart(2, '0')}${'\x01'.repeat(124)}`,
  );
  for (const section of ['summary', 'computed', 'rules'] as const) {
    const query = browserToolSchemas.BrowserInspect.parse({
      pageId: 'A',
      observationId: 'o1',
      ref: 'e1',
      section,
      properties,
    });
    for (const populated of [false, true]) {
      const content = formatBrowserInspection(
        {
          box: null,
          computed: { computedStyle: populated ? [property(properties[0]!, 'green')] : [] },
          matched: {
            matchedCSSRules: populated
              ? [rule('.target', [property(properties[0]!, 'green')])]
              : [],
          },
        },
        identity,
        query,
      );
      const result = JSON.parse(content);
      assert.ok(
        Buffer.byteLength(JSON.stringify({ content })) <= (section === 'summary' ? 12000 : 24000),
      );
      parseToolResult('BrowserInspect', {
        type: 'browser',
        action: 'inspect',
        pageId: 'A',
        content,
      });
      if (section !== 'rules') {
        assert.equal(
          result.missingProperties.length + (result.omittedMissingProperties ?? 0),
          32 - Number(populated),
        );
        assert.ok(result.omittedMissingProperties > 0);
      }
      if (section === 'summary') assert.ok(result.identityOmissions.length > 0);
      if (section !== 'rules' || (section === 'rules' && result.identityOmissions.length))
        assert.match(result.metadataNotice, /exceeded/);
      if (populated) assert.equal((result.computedStyle ?? result.rules).length, 1);
    }
  }
});
