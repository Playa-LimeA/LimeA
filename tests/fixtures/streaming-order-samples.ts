export type StreamingOrderSampleGroup = 'bug' | 'control';

export type StreamingOrderCheckKind =
  | 'after-text'
  | 'code-block'
  | 'list-marker'
  | 'blockquote-border'
  | 'table-border'
  | 'math-inline'
  | 'math-block'
  | 'hr'
  | 'image-slot'
  | 'file-ref';

export interface StreamingOrderSample {
  readonly num: string;
  readonly id: string;
  readonly section:
    'inline-format' | 'block-structure' | 'block-and-deco' | 'plain-text' | 'control';
  readonly group: StreamingOrderSampleGroup;
  readonly title: string;
  /** 应当落后于前文末字“终”淡入的检查维度。 */
  readonly check: StreamingOrderCheckKind;
  /** 本例中应与对应首字同步出现的装饰，或应依次在“终”之后出现的元素说明。 */
  readonly expectation: string;
  /** 与审计记录完全一致的流式分片序列（字节级精确）。 */
  readonly chunks: readonly string[];
}

/**
 * 31 组独立流式显示顺序测试样本（23 组已知异常 + 8 组对照），
 * 运行时不依赖任何外部文档，全部前文均以“终”字结尾作为时序锚点。
 */
export const STREAMING_ORDER_SAMPLES: readonly StreamingOrderSample[] = [
  // ---- 行内格式与列表 (01 - 09) ----
  {
    num: '01',
    id: 'li-code',
    section: 'inline-format',
    group: 'bug',
    title: '列表项断在反引号后',
    check: 'after-text',
    expectation: '第二项行内代码“示例”底色与首字同步，且“示例随后”依次在“终”之后出现',
    chunks: [
      '\n\n- 样本2。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n- `',
      '示例`随后',
    ],
  },
  {
    num: '02',
    id: 'li-bold',
    section: 'inline-format',
    group: 'bug',
    title: '列表项断在加粗起始标记后',
    check: 'after-text',
    expectation: '第二项加粗文字“示例”与“随后”依次在“终”之后出现',
    chunks: [
      '\n\n- 样本1。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n- **',
      '示例**随后',
    ],
  },
  {
    num: '03',
    id: 'li-link',
    section: 'inline-format',
    group: 'bug',
    title: '列表项断在链接的左方括号后',
    check: 'after-text',
    expectation: '第二项链接图标与首字“示”同步，且链接文字与“随后”依次在“终”之后出现',
    chunks: [
      '\n\n- 样本3。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n- [',
      '示例](https://example.invalid)随后',
    ],
  },
  {
    num: '04',
    id: 'space-code',
    section: 'inline-format',
    group: 'bug',
    title: '行内代码去掉首尾空格',
    check: 'after-text',
    expectation: '反引号内首尾空格被消去后，“甲”保持原排期，“乙”紧随“甲”在“终”之后出现',
    chunks: [
      '\n\n样本19。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终` 甲',
      ' `乙',
    ],
  },
  {
    num: '05',
    id: 'bare',
    section: 'inline-format',
    group: 'bug',
    title: '网址从普通文字变成链接',
    check: 'after-text',
    expectation: '裸网址转为链接后，站点图标与首字“h”同步，且整段网址在“终”之后依次淡入',
    chunks: [
      '\n\n样本12。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 https://',
      'example.invalid/path ',
    ],
  },
  {
    num: '06',
    id: 'format-link',
    section: 'inline-format',
    group: 'bug',
    title: '链接内的粗体跨片闭合',
    check: 'after-text',
    expectation: '链接图标与“标”同步，“标签”与“后文”均在“终”之后依次出现',
    chunks: [
      '\n\n样本3。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 [**标签',
      '**](https://example.invalid) 后文',
    ],
  },
  {
    num: '07',
    id: 'bold-nested',
    section: 'inline-format',
    group: 'bug',
    title: '加粗文字嵌套斜体',
    check: 'after-text',
    expectation: '内外格式闭合后，“嵌套 斜体 粗体 后文”依次在“终”之后出现',
    chunks: [
      '\n\n样本1。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 **嵌套 *斜体',
      '* 粗体** 后文',
    ],
  },
  {
    num: '08',
    id: 'single-strike',
    section: 'inline-format',
    group: 'bug',
    title: '单波浪线删除线跨片闭合',
    check: 'after-text',
    expectation: '单波浪线闭合后，“文字”与“后文”均在“终”之后依次出现',
    chunks: [
      '\n\n样本2。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 ~文字',
      '~ 后文',
    ],
  },
  {
    num: '09',
    id: 'brackets',
    section: 'inline-format',
    group: 'bug',
    title: '方括号回退成普通文字',
    check: 'after-text',
    expectation: '回退后的“[备注]之后”严格排在“终”之后，“[”不抢跑',
    chunks: [
      '\n\n样本4。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终[备注]',
      '之后',
    ],
  },

  // ---- 段落结构改变 (10 - 13) ----
  {
    num: '10',
    id: 'title',
    section: 'block-structure',
    group: 'bug',
    title: '段落转成二级标题',
    check: 'after-text',
    expectation: '“小标题”转为 h2 后继承原排期，不早于“终”出现',
    chunks: [
      '\n\n样本5。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n小标题',
      '\n---\n',
    ],
  },
  {
    num: '11',
    id: 'table-names',
    section: 'block-structure',
    group: 'bug',
    title: '表格分隔行分两次到达',
    check: 'table-border',
    expectation: '表格识别后，“名称”“版本”及表格外框/表头底边均跟随排期在“终”之后出现',
    chunks: [
      '\n\n样本7。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n|名称|版本|\n|---|',
      '---|\n',
    ],
  },
  {
    num: '12',
    id: 'nested-item',
    section: 'block-structure',
    group: 'bug',
    title: '单段列表项增加第二段',
    check: 'list-marker',
    expectation: '列表项转为宽松结构后，圆点与“甲乙”保留原排期，“第二段”顺延在后',
    chunks: [
      '\n\n样本8。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n- 甲乙',
      '\n\n  第二段',
    ],
  },
  {
    num: '13',
    id: 'split-hr',
    section: 'block-structure',
    group: 'bug',
    title: '分隔线分两次到达',
    check: 'hr',
    expectation: '分隔线作为独立展示对象排在“终”之后，“正文”排在分隔线之后',
    chunks: [
      '\n\n样本6。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n--',
      '-\n\n正文',
    ],
  },

  // ---- 整块内容和装饰 (14 - 22) ----
  {
    num: '14',
    id: 'code',
    section: 'block-and-deco',
    group: 'bug',
    title: '代码块外框、语言栏和代码',
    check: 'code-block',
    expectation: '代码块整体占一个时序位，排在“终”之后，“完成”排在代码块之后',
    chunks: [
      '\n\n样本17。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n```js\nconst value = 42;\n```\n\n完成',
    ],
  },
  {
    num: '15',
    id: 'list-delta',
    section: 'block-and-deco',
    group: 'bug',
    title: '无序列表圆点',
    check: 'list-marker',
    expectation: '追加首项文字后，无序列表圆点仍跟随“第”字，不早于“终”显示',
    chunks: [
      '\n\n样本18。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n- 第一项',
      '继续显示文字',
    ],
  },
  {
    num: '16',
    id: 'num-grow',
    section: 'block-and-deco',
    group: 'bug',
    title: '有序列表序号',
    check: 'list-marker',
    expectation: '追加第二项时，第一项序号继续跟随“记”字，第二项序号跟随“新”字',
    chunks: [
      '\n\n样本8。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n1. 记录正文',
      '\n2. 新增',
    ],
  },
  {
    num: '17',
    id: 'math',
    section: 'block-and-deco',
    group: 'bug',
    title: '行内分式和根号',
    check: 'math-inline',
    expectation: '行内公式整体入场，分数线和根号均不早于“终”显示，“与后文”在其后',
    chunks: [
      '\n\n样本14。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 $\\frac{x}{y}+\\sqrt{x}$ 与后文',
    ],
  },
  {
    num: '18',
    id: 'block-math',
    section: 'block-and-deco',
    group: 'bug',
    title: '独立公式',
    check: 'math-block',
    expectation: '块级公式整体入场，分数线和根号不早于“终”显示，“后文”在其后',
    chunks: [
      '\n\n样本6。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n$$\n\\frac{a}{b}+\\sqrt{x}\n$$\n\n后文',
    ],
  },
  {
    num: '19',
    id: 'quote',
    section: 'block-and-deco',
    group: 'bug',
    title: '引用左边线',
    check: 'blockquote-border',
    expectation: '引用左边框跟随引用首字“这”一起淡入，不早于“终”显示',
    chunks: [
      '\n\n样本15。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n> 这是一段引用。',
    ],
  },
  {
    num: '20',
    id: 'table',
    section: 'block-and-deco',
    group: 'bug',
    title: '完整表格的边框',
    check: 'table-border',
    expectation: '表格外框和各行底边分别跟随表格/行首字淡入，不早于“终”显示',
    chunks: [
      '\n\n样本16。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n|甲列|乙列|\n|---|---|\n|一|二|',
    ],
  },
  {
    num: '21',
    id: 'local',
    section: 'block-and-deco',
    group: 'bug',
    title: '本地图片加载提示',
    check: 'image-slot',
    expectation: '本地图片占位框整体占一个时序位，不早于“终”显示',
    chunks: [
      '\n\n样本13。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 ![预览](output/sample.png)',
    ],
  },
  {
    num: '22',
    id: 'unfinished-image',
    section: 'block-and-deco',
    group: 'bug',
    title: '未闭合图片的占位框',
    check: 'image-slot',
    expectation: '未闭合图片占位框整体占一个时序位，不早于“终”显示',
    chunks: ['\n\n样本5。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 ![预览'],
  },

  // ---- 大批量纯文本 (23) ----
  {
    num: '23',
    id: 'burst',
    section: 'plain-text',
    group: 'bug',
    title: '后一片首字追过前一片末字',
    check: 'after-text',
    expectation: '连续 220 个“甲”+“终”后紧跟“后”，“后”的开始时刻不得早于“终”',
    chunks: [`\n\n样本7。${'甲'.repeat(220)}终`, '后'],
  },

  // ---- 对照组 (24 - 31) ----
  {
    num: '24',
    id: 'li-plain',
    section: 'control',
    group: 'control',
    title: '普通无序列表',
    check: 'after-text',
    expectation: '第二项无额外格式标记，“示例随后”按顺序在“终”之后淡入',
    chunks: [
      '\n\n- 样本4。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n- ',
      '示例随后',
    ],
  },
  {
    num: '25',
    id: 'inline-code',
    section: 'control',
    group: 'control',
    title: '一次发完整的行内代码',
    check: 'after-text',
    expectation: '行内代码底色与首字“w”同步，“word 了”依次在“终”之后出现',
    chunks: ['\n\n样本10。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 `word` 了'],
  },
  {
    num: '26',
    id: 'normal-style',
    section: 'control',
    group: 'control',
    title: '一次发完整的加粗、斜体和删除线',
    check: 'after-text',
    expectation: '加粗、斜体、删除线文字均在“终”之后依次淡入',
    chunks: [
      '\n\n样本9。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 **加粗**，*斜体*，~~删除~~。',
    ],
  },
  {
    num: '27',
    id: 'strike',
    section: 'control',
    group: 'control',
    title: '单独测试完整双波浪线',
    check: 'after-text',
    expectation: '双波浪线删除线文字及后续文字依次在“终”之后出现',
    chunks: [
      '\n\n样本11。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 ~~删除线~~ 文字。',
    ],
  },
  {
    num: '28',
    id: 'ref',
    section: 'control',
    group: 'control',
    title: '一次发完整的文件引用',
    check: 'file-ref',
    expectation: '文件引用图标与文件名整体在“终”之后入场',
    chunks: [
      '\n\n样本11。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 [参考](./docs/example.md#L4)',
    ],
  },
  {
    num: '29',
    id: 'hr',
    section: 'control',
    group: 'control',
    title: '一次发完整的分隔线',
    check: 'hr',
    expectation: '分隔线在“终”之后入场，“分隔线后方”排在分隔线之后',
    chunks: [
      '\n\n样本12。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n---\n\n分隔线后方',
    ],
  },
  {
    num: '30',
    id: 'math-closed',
    section: 'control',
    group: 'control',
    title: '补全简单行内公式',
    check: 'math-inline',
    expectation: '简单行内公式闭合后整体排在“终”之后，“后文”排在公式之后',
    chunks: [
      '\n\n样本9。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终 $x+1',
      '$ 后文',
    ],
  },
  {
    num: '31',
    id: 'math-block',
    section: 'control',
    group: 'control',
    title: '补全未完成的块级分式',
    check: 'math-block',
    expectation: '块级分式闭合前后保持整体排期，不早于“终”显示，“后”排在其后',
    chunks: [
      '\n\n样本10。正在测量这段文字的显示顺序。请观察最后一个字和后面的内容。终\n\n$$\n\\frac{a}',
      '{b}\n$$\n\n后',
    ],
  },
];
