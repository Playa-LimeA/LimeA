import { marked, type Token, type Tokens } from 'marked';
import { outputViewsToMarkdown } from '../../shared/output-view-markdown.ts';
import type { SpeechTextPreferences } from '../../shared/contracts/speech.ts';
import { detectReplyLocale, type ReplyLocale } from '../../shared/reply-language.ts';

export const SPEECH_TEXT_CONVERTER_VERSION = 'markdown-v3';

export interface SpeechTextOptions extends Partial<SpeechTextPreferences> {
  mode?: 'default' | 'learn';
  maxTableRows?: number;
}

export interface SpeechTextResult {
  text: string;
  warnings: string[];
  converterVersion: string;
}

const ORDINALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const URL = /https?:\/\/[^\s<>()]+/gi;
const LABELS = {
  'zh-CN': {
    period: '。',
    comma: '，',
    table: '请查看下面的表格',
    formula: '请查看下面的公式',
    code: (language: string) => '请查看下面的' + (language ? ' ' + language + ' ' : '') + '代码块',
    inlineCode: '一段行内代码',
    link: '这里有一个链接',
    image: (alt: string) => (alt ? '图片：' + alt : '这里有一张图片'),
    quote: (content: string) => '引用内容：' + content,
    row: (index: number, values: string[]) =>
      '第' + (index < 5 ? ORDINALS[index] : index + 1) + '行，' + values.join('，'),
    cell: (header: string, value: string) => header + '是' + value,
    item: (index: number, content: string) =>
      '第' + (ORDINALS[index] ?? index + 1) + '项，' + content,
    path: '一个文件路径',
    identifier: '一个标识符',
    lessThan: '小于',
    greaterThan: '大于',
    doubleQuote: '引号',
    singleQuote: '单引号',
  },
  'en-US': {
    period: '.',
    comma: ', ',
    table: 'Please see the table below',
    formula: 'Please see the formula below',
    code: (language: string) =>
      'Please see the ' + (language ? language + ' ' : '') + 'code block below',
    inlineCode: 'a snippet of inline code',
    link: 'a link',
    image: (alt: string) => (alt ? 'Image: ' + alt : 'There is an image here'),
    quote: (content: string) => 'Quote: ' + content,
    row: (index: number, values: string[]) => 'Row ' + (index + 1) + ', ' + values.join(', '),
    cell: (header: string, value: string) => header + ' is ' + value,
    item: (index: number, content: string) => 'Item ' + (index + 1) + ', ' + content,
    path: 'a file path',
    identifier: 'an identifier',
    lessThan: 'less than',
    greaterThan: 'greater than',
    doubleQuote: 'quote',
    singleQuote: 'single quote',
  },
};

interface SpeechContext extends SpeechTextOptions {
  locale: ReplyLocale;
  labels: (typeof LABELS)[ReplyLocale];
}

const LANGUAGE_NAMES: Record<string, string> = {
  ts: 'TypeScript',
  typescript: 'TypeScript',
  js: 'JavaScript',
  javascript: 'JavaScript',
  tsx: 'TSX',
  jsx: 'JSX',
  py: 'Python',
  python: 'Python',
  sh: 'Shell',
  bash: 'Shell',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  sql: 'SQL',
  cpp: 'C++',
  csharp: 'C sharp',
  java: 'Java',
  rust: 'Rust',
  go: 'Go',
};

function reminder(text: string, context: SpeechContext): string {
  const nickname = context.nickname?.trim();
  if (!nickname) return text;
  const message = context.locale === 'en-US' ? text.charAt(0).toLowerCase() + text.slice(1) : text;
  return nickname + context.labels.comma + message;
}

function addWarning(warnings: string[], warning: string): void {
  if (!warnings.includes(warning)) warnings.push(warning);
}

function decodeEntities(text: string, labels: SpeechContext['labels']): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, labels.lessThan)
    .replace(/&gt;/gi, labels.greaterThan)
    .replace(/&quot;/gi, labels.doubleQuote)
    .replace(/&#39;|&apos;/gi, labels.singleQuote);
}

function spokenIdentifier(value: string): string {
  return value
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isComplexLatex(latex: string): boolean {
  return (
    /\\(?:int|sum|prod|lim|begin|matrix|cases|left|right|overline|underbrace)(?:\b|[_^{])/.test(
      latex,
    ) || latex.length > 90
  );
}

const MATH_REPLACEMENTS = [
  [/\\int_\{([^{}]+)\}\^\{([^{}]+)\}/g, '从 $1 到 $2 的积分', 'integral from $1 to $2'],
  [/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$2 分之 $1', '$1 over $2'],
  [/\\sqrt\{([^{}]+)\}/g, '根号 $1', 'square root of $1'],
  [/([A-Za-z\d}])\^\{?2\}?/g, '$1 的平方', '$1 squared'],
  [/([A-Za-z\d}])\^\{?3\}?/g, '$1 的立方', '$1 cubed'],
  [/([A-Za-z\d}])\^\{([^{}]+)\}/g, '$1 的 $2 次方', '$1 to the power of $2'],
  [/([A-Za-z\d}])_\{?([^{}\s]+)\}?/g, '$1 下标 $2', '$1 subscript $2'],
  [/\\(?:mathrm|mathbf|text)\{([^{}]+)\}/g, '$1', '$1'],
  [/\\infty/g, '无穷', 'infinity'],
  [/\\pi/g, '派', 'pi'],
  [/\\alpha/g, '阿尔法', 'alpha'],
  [/\\beta/g, '贝塔', 'beta'],
  [/\\gamma/g, '伽马', 'gamma'],
  [/\\theta/g, '西塔', 'theta'],
  [/\\lambda/g, '兰姆达', 'lambda'],
  [/\\Delta/g, '德尔塔', 'delta'],
  [/\\int/g, '积分', 'integral'],
  [/\\sum/g, '求和', 'sum'],
  [/\\times|\\cdot/g, ' 乘以 ', ' times '],
  [/\\div/g, ' 除以 ', ' divided by '],
  [/\\pm/g, ' 正负 ', ' plus or minus '],
  [/\\leq?|≤/g, ' 小于等于 ', ' less than or equal to '],
  [/\\geq?|≥/g, ' 大于等于 ', ' greater than or equal to '],
  [/\\neq?|≠/g, ' 不等于 ', ' does not equal '],
  [/=/g, ' 等于 ', ' equals '],
  [/\+/g, ' 加 ', ' plus '],
  [/(?<![A-Za-z])-(?=\S)/g, '负 ', 'negative '],
] as const;

function latexToSpeech(latex: string, locale: ReplyLocale): string {
  let result = latex;
  for (const [pattern, chinese, english] of MATH_REPLACEMENTS) {
    result = result.replace(pattern, locale === 'zh-CN' ? chinese : english);
  }
  result = result
    .replace(/\{/g, ' ')
    .replace(/\}/g, ' ')
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/[\\$]/g, ' ');
  if (locale === 'zh-CN') result = result.replace(/\b([A-Za-z])(?=[A-Za-z])/g, '$1 ');
  return result.replace(/\s+/g, ' ').trim();
}

function replaceMath(text: string, convert: (match: string, latex: string) => string): string {
  return text
    .replace(/\$\$([\s\S]+?)\$\$/g, convert)
    .replace(/\\\[([\s\S]+?)\\\]/g, convert)
    .replace(/\$([^$\n]+?)\$/g, convert)
    .replace(/\\\((.+?)\\\)/g, convert);
}

function sanitizePlainText(text: string, context: SpeechContext, warnings: string[]): string {
  const { labels, locale } = context;
  return replaceMath(decodeEntities(text, labels), (_match, latex) => {
    if (isComplexLatex(latex) && context.mode !== 'learn') {
      addWarning(warnings, 'complex-formula-skipped');
      return reminder(labels.formula, context);
    }
    return latexToSpeech(latex, locale);
  })
    .replace(/♪/g, labels.period)
    .replace(URL, labels.link)
    .replace(/\b[A-Za-z]:\\(?:[^\\\s,，。；;]+\\?)+/g, labels.path)
    .replace(/(?:^|\s)\/(?:[^/\s]+\/)+[^\s,，。；;]*/g, ' ' + labels.path)
    .replace(/\b[a-f\d]{32,}\b/gi, labels.identifier)
    .replace(/\s+/g, ' ');
}

/** 从任意 token 安全取内联子 token：marked 的 Generic 变体（type 为宽 string，
 *  带 [key: string]: any 索引）无法被 switch 判别收窄，且各变体 tokens 字段
 *  可选性不一，统一收敛为非空列表。 */
function childTokens(token: Token): Token[] {
  const child = (token as { tokens?: Token[] }).tokens;
  return Array.isArray(child) ? child : [];
}

function inlineText(tokens: Token[], context: SpeechContext, warnings: string[]): string {
  const { labels } = context;
  return tokens
    .map((token) => {
      switch (token.type) {
        case 'escape':
          return sanitizePlainText(token.text, context, warnings);
        case 'text': {
          const inline = childTokens(token);
          return inline.length
            ? inlineText(inline, context, warnings)
            : sanitizePlainText(token.text, context, warnings);
        }
        case 'strong':
        case 'em':
        case 'del':
          return inlineText(childTokens(token), context, warnings);
        case 'codespan':
          return token.text.length <= 48 ? spokenIdentifier(token.text) : labels.inlineCode;
        case 'link': {
          const label = inlineText(childTokens(token), context, warnings).trim();
          return /^https?:\/\//i.test(token.text) || !label ? labels.link : label;
        }
        case 'image': {
          const alt = sanitizePlainText(token.text, context, warnings).trim();
          return labels.image(alt);
        }
        case 'br':
          return labels.comma;
        case 'html':
          return '';
        default: {
          const inline = childTokens(token);
          return inline.length ? inlineText(inline, context, warnings) : '';
        }
      }
    })
    .filter(Boolean)
    .join('');
}

function stripTerminalPunctuation(text: string): string {
  return text.trim().replace(/[。！？；，、,.!?;:：]+$/g, '');
}

function sentence(text: string, labels: SpeechContext['labels']): string {
  const cleaned = text.trim();
  if (!cleaned) return '';
  return /[。！？!?]$/.test(cleaned) || (labels.period === '.' && cleaned.endsWith('.'))
    ? cleaned
    : cleaned + labels.period;
}

function tableText(token: Tokens.Table, context: SpeechContext, warnings: string[]): string {
  const { labels } = context;
  const maxRows = Math.max(1, context.maxTableRows ?? 4);
  if (token.rows.length > maxRows) {
    addWarning(warnings, 'large-table-skipped');
    return sentence(reminder(labels.table, context), labels);
  }
  const headers = token.header.map((cell) =>
    stripTerminalPunctuation(inlineText(cell.tokens, context, warnings)),
  );
  return token.rows
    .map((row, rowIndex) => {
      const values = row
        .map((cell, columnIndex) => {
          const value = stripTerminalPunctuation(inlineText(cell.tokens, context, warnings));
          const header = headers[columnIndex];
          return header ? labels.cell(header, value) : value;
        })
        .filter(Boolean);
      return sentence(labels.row(rowIndex, values), labels);
    })
    .join(' ');
}

function blockText(tokens: Token[], context: SpeechContext, warnings: string[]): string[] {
  const { labels } = context;
  const blocks: string[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'heading':
      case 'paragraph':
        blocks.push(sentence(inlineText(childTokens(token), context, warnings), labels));
        break;
      case 'text': {
        const inline = childTokens(token);
        blocks.push(
          sentence(
            inline.length
              ? inlineText(inline, context, warnings)
              : sanitizePlainText(token.text, context, warnings),
            labels,
          ),
        );
        break;
      }
      case 'blockquote': {
        const content = stripTerminalPunctuation(
          blockText(childTokens(token), context, warnings).join(' '),
        );
        if (content) blocks.push(sentence(labels.quote(content), labels));
        break;
      }
      // case 命中时联合里混有 Generic（type 为宽 string），cast 回具体类型取字段
      case 'list': {
        const list = token as Tokens.List;
        list.items.forEach((item, index) => {
          const content = stripTerminalPunctuation(
            blockText(item.tokens, context, warnings).join(' '),
          );
          if (content) blocks.push(sentence(labels.item(index, content), labels));
        });
        break;
      }
      case 'code': {
        const language = token.lang?.trim().split(/\s+/)[0].toLowerCase() ?? '';
        const label = LANGUAGE_NAMES[language] ?? (language ? spokenIdentifier(language) : '');
        blocks.push(sentence(reminder(labels.code(label), context), labels));
        break;
      }
      case 'table':
        blocks.push(tableText(token as Tokens.Table, context, warnings));
        break;
      case 'html':
      case 'space':
      case 'hr':
      case 'def':
        break;
      default: {
        const inline = childTokens(token);
        if (inline.length) blocks.push(...blockText(inline, context, warnings));
      }
    }
  }
  return blocks.filter(Boolean);
}

function replyLocaleFromTokens(tokens: Token[]): ReplyLocale {
  const prose: string[] = [];
  void marked.walkTokens(tokens, (token) => {
    if (token.type === 'text' && !childTokens(token).length) {
      prose.push(replaceMath(token.text, () => ' ').replace(URL, ' '));
    }
  });
  return detectReplyLocale(prose.join(' '));
}

export function markdownToSpeechText(
  markdown: string,
  options: SpeechTextOptions = {},
): SpeechTextResult {
  const warnings: string[] = [];
  let tokens: Token[];
  try {
    tokens = marked.lexer(outputViewsToMarkdown(markdown), { gfm: true, breaks: false });
  } catch {
    addWarning(warnings, 'markdown-parse-failed');
    const locale =
      options.replyLanguage === 'auto'
        ? detectReplyLocale(markdown)
        : (options.replyLanguage ?? 'zh-CN');
    const labels = LABELS[locale];
    return {
      text: sentence(sanitizePlainText(markdown, { ...options, locale, labels }, warnings), labels),
      warnings,
      converterVersion: SPEECH_TEXT_CONVERTER_VERSION,
    };
  }
  const locale =
    options.replyLanguage === 'auto'
      ? replyLocaleFromTokens(tokens)
      : (options.replyLanguage ?? 'zh-CN');
  const context: SpeechContext = { ...options, locale, labels: LABELS[locale] };
  return {
    text: blockText(tokens, context, warnings).join(' ').replace(/\s+/g, ' ').trim(),
    warnings,
    converterVersion: SPEECH_TEXT_CONVERTER_VERSION,
  };
}
