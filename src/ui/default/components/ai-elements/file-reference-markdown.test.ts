import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Streamdown, defaultRehypePlugins, type StreamdownProps } from 'streamdown';
import {
  formatFileReferenceLabel,
  parseRenderedFileReference,
  type FileReference,
} from '../../../../shared/file-reference.ts';
import {
  generatedImageSources,
  LOCAL_IMAGE_PREFIX,
} from '../../../../shared/local-image-reference.ts';
import {
  createFileReferenceMarkdownAdapter,
  GENERATED_IMAGE_GALLERY_PREFIX,
  GENERATED_IMAGE_PREVIEW_PREFIX,
} from './file-reference-markdown.ts';
import { INCOMPLETE_LINK, streamingRemendOptions } from './streaming-markdown.ts';

function render(
  source: string,
  rehypePlugins?: StreamdownProps['rehypePlugins'],
  mode: 'static' | 'streaming' = 'static',
  parseMarkdownIntoBlocksFn?: StreamdownProps['parseMarkdownIntoBlocksFn'],
) {
  const hrefs: (string | null)[] = [];
  const references: FileReference[] = [];
  const html = renderToStaticMarkup(
    createElement(
      Streamdown,
      {
        mode,
        linkSafety: { enabled: false },
        remend: streamingRemendOptions,
        ...(rehypePlugins ? { rehypePlugins } : {}),
        ...(parseMarkdownIntoBlocksFn ? { parseMarkdownIntoBlocksFn } : {}),
        components: {
          a: ({ href, children }) => {
            hrefs.push(typeof href === 'string' ? href : null);
            const reference = typeof href === 'string' ? parseRenderedFileReference(href) : null;
            if (reference) references.push(reference);
            return createElement(
              'span',
              null,
              reference ? formatFileReferenceLabel(reference) : children,
            );
          },
        },
      },
      source,
    ),
  );
  return { hrefs, references, html };
}

test('流式未完成链接在标签闭合与地址补齐之间保留占位', () => {
  const { rehypePlugins } = createFileReferenceMarkdownAdapter();
  for (const source of [
    '见 [界面契约',
    '见 [界面契约]',
    '见 [界面契约](',
    '见 [界面契约](./docs/',
  ]) {
    assert.deepEqual(render(source, rehypePlugins, 'streaming').hrefs, [INCOMPLETE_LINK], source);
  }
  assert.deepEqual(render('见 [界面契约]', rehypePlugins).hrefs, []);
  assert.deepEqual(render('见 [界面契约](./docs/contract.md)', rehypePlugins, 'streaming').hrefs, [
    '/docs/contract.md',
  ]);
});

test('流式链接占位跳过代码、图片、转义、脚注和已有定义的引用', () => {
  for (const source of [
    '见 `[代码]',
    '```txt\n[代码]',
    '见 ![图片]',
    String.raw`见 \[括号]`,
    '见 [^脚注]',
    '见 [文档][未定义]',
  ]) {
    assert.deepEqual(render(source, undefined, 'streaming').hrefs, [], source);
  }
  assert.deepEqual(
    render('[文档]: https://example.org\n\n见 [文档]', undefined, 'streaming', (source) => [source])
      .hrefs,
    ['https://example.org/'],
  );
});

test('真实 Streamdown 清理链保留文件地址、范围及目标标签', () => {
  const adapter = createFileReferenceMarkdownAdapter();
  assert.equal(adapter.available, true);
  assert.match(render('[x](src/app.ts#L42-L60)').html, /\[blocked\]/);
  const cases = [
    ['[x](package.json)', '/package.json', { relativePath: 'package.json' }],
    [
      '[README](src/app.ts#L42-L60)',
      '/src/app.ts#L42-L60',
      {
        relativePath: 'src/app.ts',
        location: { line: 42, endLine: 60 },
      },
    ],
    [
      '[x](./src/app.ts#L42)',
      '/src/app.ts#L42',
      {
        relativePath: 'src/app.ts',
        location: { line: 42 },
      },
    ],
    [
      '[x](src/%252e%252e/literal.ts#L2)',
      '/src/%252e%252e/literal.ts#L2',
      {
        relativePath: 'src/%2e%2e/literal.ts',
        location: { line: 2 },
      },
    ],
    [
      '[x](docs/%E4%B8%AD%E6%96%87%20%28a%29.md#L2)',
      '/docs/%E4%B8%AD%E6%96%87%20%28a%29.md#L2',
      {
        relativePath: 'docs/中文 (a).md',
        location: { line: 2 },
      },
    ],
  ] as const;
  for (const [source, href, reference] of cases) {
    const result = render(source, adapter.rehypePlugins);
    assert.deepEqual(result.hrefs, [href], source);
    assert.deepEqual(result.references, [reference], source);
    assert.equal(result.html.includes('[blocked]'), false, source);
  }
  const labeled = render('[README](src/app.ts#L42-L60)', adapter.rehypePlugins);
  assert.match(labeled.html, /app\.ts:42–60/);
  assert.equal(labeled.html.includes('README'), false);
});

test('清理前拒绝越界、非法位置及伪装的绝对链接，内容安全仍由默认链处理', () => {
  const { rehypePlugins } = createFileReferenceMarkdownAdapter();
  const rejected = [
    '[x](./src/%2E%2E/%2E%2E/x.ts#L2)',
    '[x](src/a.ts#L0)',
    '[x](src/a.ts#L4-L2)',
    '[x](src/a.ts#L9999999999999999999999)',
    '<a href="/etc/passwd">x</a>',
    '<a href="file:///repo/a.ts">x</a>',
    '<a href="javascript:alert(1)" onclick="alert(2)">x</a>',
    '<script>window.__fileReferenceScript = true</script>',
  ];
  for (const source of rejected) {
    const result = render(source, rehypePlugins);
    assert.deepEqual(result.references, [], source);
    assert.equal(result.html.includes('<script'), false);
    assert.equal(result.html.includes('onclick='), false);
    assert.equal(
      result.hrefs.some((href) => Boolean(href)),
      false,
      source,
    );
  }
  const source = '[site](https://example.com/src/a.ts#L42)\n\n![image](https://example.com/a.png)';
  const result = render(source, rehypePlugins);
  assert.deepEqual(result.hrefs, ['https://example.com/src/a.ts#L42']);
  assert.deepEqual(result.references, []);
  assert.match(result.html, /src="https:\/\/example.com\/a.png"/);
  const code = render('`[x](src/app.ts#L42)`\n\n```text\n[x](src/app.ts#L42)\n```', rehypePlugins);
  assert.deepEqual(code.references, []);
});

test('默认插件顺序失配显式禁用文件引用，不删除已有安全插件', () => {
  const { raw: _raw, ...withoutRaw } = defaultRehypePlugins;
  const adapter = createFileReferenceMarkdownAdapter(withoutRaw);
  assert.equal(adapter.available, false);
  assert.deepEqual(adapter.rehypePlugins, Object.values(withoutRaw));
  const reordered = {
    harden: defaultRehypePlugins.harden!,
    raw: defaultRehypePlugins.raw!,
    sanitize: defaultRehypePlugins.sanitize!,
  };
  assert.equal(createFileReferenceMarkdownAdapter(reordered).available, false);
});

test('图库中已成功的图片引用显示标题，其他消息、普通图片和代码沿用原规则', () => {
  const reference = 'generated:7a2b6833-dfb4-4313-bcda-6cb25006f9b0';
  const source = '![窗边的夜与泡泡](' + reference + ')';
  const ordinary = createFileReferenceMarkdownAdapter().rehypePlugins;
  const gallery = createFileReferenceMarkdownAdapter(undefined, [reference]).rehypePlugins;
  assert.match(render(source, ordinary).html, /Image blocked/i);
  const caption = render(source, gallery).html;
  assert.match(caption, /窗边的夜与泡泡/);
  assert.doesNotMatch(caption, /Image blocked|<img|generated:/i);
  assert.match(
    render(source.replace(reference, reference + '-other'), gallery).html,
    /Image blocked/i,
  );
  assert.match(render('`' + source + '`', gallery).html, /generated:/);
  assert.match(
    render('![封面](https://example.com/cover.png)', gallery).html,
    /src="https:\/\/example.com\/cover.png"/,
  );
});

test('聊天正文内的显式生图引用按所属消息路由到图库或历史预览', () => {
  const current = '7a2b6833-dfb4-4313-bcda-6cb25006f9b0';
  const history = 'b634fae4-572e-43b7-980f-cd93f8277453';
  const gallery = ['generated:' + current];
  const source = `![刚生成的窗景](generated:${current})\n\n![之前的封面](generated:${history})`;
  const plugins = createFileReferenceMarkdownAdapter(
    undefined,
    gallery,
    generatedImageSources(source),
  ).rehypePlugins;
  const html = render(source, plugins).html;
  assert.ok(html.includes(GENERATED_IMAGE_GALLERY_PREFIX + current));
  assert.ok(html.includes(GENERATED_IMAGE_PREVIEW_PREFIX + history));
  assert.doesNotMatch(html, /generated:|Image blocked/i);
  const linkedImage = render(
    `[![链接中的生图](generated:${history})](https://example.com)`,
    plugins,
  );
  assert.ok(linkedImage.html.includes(GENERATED_IMAGE_PREVIEW_PREFIX + history));
  assert.deepEqual(linkedImage.hrefs, []);

  for (const invalid of [
    '![尚未闭合](generated:' + current,
    '<img alt="原始 HTML" src="generated:' + current + '">',
    '[普通链接](generated:' + current + ')',
    '`![代码](generated:' + current + ')`',
  ]) {
    const invalidPlugins = createFileReferenceMarkdownAdapter(
      undefined,
      gallery,
      generatedImageSources(invalid),
    ).rehypePlugins;
    const rejected = render(invalid, invalidPlugins).html;
    assert.equal(rejected.includes(GENERATED_IMAGE_GALLERY_PREFIX), false, invalid);
    assert.equal(rejected.includes(GENERATED_IMAGE_PREVIEW_PREFIX), false, invalid);
  }

  const forged = `![非工具结果](${GENERATED_IMAGE_PREVIEW_PREFIX}${history})`;
  assert.ok(
    render(forged, plugins).html.includes(
      LOCAL_IMAGE_PREFIX + encodeURIComponent(GENERATED_IMAGE_PREVIEW_PREFIX + history),
    ),
  );
});

test('同编号的原始 HTML 和引用式图片不能借用显式生图引用', () => {
  const id = 'b634fae4-572e-43b7-980f-cd93f8277453';
  const reference = 'generated:' + id;
  const source = [
    `![直接图片](${reference})`,
    `<a href="https://example.com/source"><img alt="原始图片" src="${reference}"></a>`,
    '![引用式图片][previous]',
    `[previous]: ${reference}`,
  ].join('\n\n');
  const plugins = createFileReferenceMarkdownAdapter(
    undefined,
    [],
    generatedImageSources(source),
  ).rehypePlugins;
  const { hrefs, html } = render(source, plugins);
  const preview = `src="${GENERATED_IMAGE_PREVIEW_PREFIX}${id}"`;
  assert.equal(html.split(preview).length - 1, 1);
  assert.match(html, /alt="直接图片"/);
  assert.deepEqual(hrefs, ['https://example.com/source']);

  const streaming = `![直接图片](${reference})\n\n![未闭合](${reference}`;
  const streamingResult = render(streaming, plugins, 'streaming');
  assert.equal(streamingResult.html.split(preview).length - 1, 1);
});

test('知识引用经过真实清理链保留身份，伪造路径不能成为文件引用', () => {
  const { rehypePlugins } = createFileReferenceMarkdownAdapter();
  const result = render('[原文](knowledge:citation_123-Ab)', rehypePlugins);
  assert.deepEqual(result.hrefs, ['#limea-knowledge-citation_123-Ab']);
  assert.deepEqual(result.references, []);
  for (const source of [
    '[x](knowledge:../secret)',
    '[x](knowledge:file:///secret)',
    '[x](knowledge:a%2Fb)',
  ]) {
    const invalid = render(source, rehypePlugins);
    assert.deepEqual(invalid.references, []);
    assert.equal(invalid.hrefs.some(Boolean), false);
  }
});
