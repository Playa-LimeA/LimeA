import { win32 } from 'node:path';
import type { InferredCommandPath, ShellDialect } from '../../shared/contracts/commands.ts';
import { inferPosixPaths } from './path-inference-posix.ts';

// 只在命令被沙箱拦截后运行，用来填写批准卡；漏判由沙箱兜底，误判只多一项批准。
// 不追踪变量赋值与字符串拼接，不解析脚本文件内部。

interface Token {
  text: string;
  /** 单引号字面量：PowerShell 不展开其中的变量。 */
  literal: boolean;
  redirect?: 'read' | 'write';
}

const POWERSHELL_WRITE_ALL = new Set([
  'set-content',
  'add-content',
  'clear-content',
  'out-file',
  'new-item',
  'remove-item',
  'rename-item',
  'export-csv',
  'tee-object',
  'sc',
  'ac',
  'clc',
  'ni',
  'ri',
  'rni',
  'rm',
  'rmdir',
  'del',
  'erase',
  'rd',
  'ren',
  'mkdir',
  'md',
]);
const POWERSHELL_COPY = new Set([
  'copy-item',
  'move-item',
  'cp',
  'cpi',
  'copy',
  'mv',
  'mi',
  'move',
]);
const CMD_WRITE_ALL = new Set(['del', 'erase', 'mkdir', 'md', 'rmdir', 'rd', 'ren', 'rename']);
const CMD_COPY = new Set(['copy', 'move', 'xcopy', 'robocopy']);

/** 按方言切分语句与词元：识别引号、转义、语句分隔符和重定向。 */
function tokenize(command: string, dialect: 'pwsh' | 'cmd'): Token[][] {
  const escape = dialect === 'pwsh' ? '`' : '^';
  const statements: Token[][] = [];
  let tokens: Token[] = [];
  let text = '';
  let literal = false;
  let started = false;
  let quote: '"' | "'" | null = null;
  let redirect: Token['redirect'];
  const flush = () => {
    if (started) tokens.push({ text, literal, ...(redirect ? { redirect } : {}) });
    if (started) redirect = undefined;
    text = '';
    literal = false;
    started = false;
  };
  const endStatement = () => {
    flush();
    if (tokens.length) statements.push(tokens);
    tokens = [];
    redirect = undefined;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote) {
      if (char === quote) quote = null;
      else if (char === escape && quote === '"' && i + 1 < command.length) text += command[++i];
      else text += char;
      continue;
    }
    if (char === escape && i + 1 < command.length) {
      text += command[++i];
      started = true;
      continue;
    }
    if (char === '"' || (char === "'" && dialect === 'pwsh')) {
      quote = char;
      started = true;
      if (char === "'") literal = true;
      continue;
    }
    if (char === ';' || char === '|' || char === '&' || char === '\n' || char === '\r') {
      endStatement();
      while (command[i + 1] === char) i++;
      continue;
    }
    if (char === '>' || char === '<') {
      // PowerShell 中紧贴在裸词尾的 > 属于参数文本（实测 `echo x> f`、`echo $a>f` 不写文件）；
      // 紧跟引号或括号之后仍是重定向（`echo "x">f`、`echo (1)>f` 会写文件）；流编号 2>、*> 除外。
      if (
        dialect === 'pwsh' &&
        started &&
        !/^[0-9*]$/.test(text) &&
        !/["')]/.test(command[i - 1] ?? '')
      ) {
        text += char;
        continue;
      }
      // 2>、*> 中的流编号属于重定向符本身。
      if (/^[0-9*]$/.test(text) && started) {
        text = '';
        started = false;
      } else flush();
      while (command[i + 1] === '>') i++;
      if (command[i + 1] === '&') i += 2;
      else redirect = char === '>' ? 'write' : 'read';
      continue;
    }
    if (/\s/.test(char)) {
      flush();
      continue;
    }
    text += char;
    started = true;
  }
  endStatement();
  return statements;
}

const PATH_START =
  /^(?:[A-Za-z]:[\\/]|\\\\[^\\]|~(?:[\\/]|$)|%[A-Za-z_][\w()]*%|\$env:\w+|\$\{env:\w+\}|\$HOME\b|\.\.(?:[\\/]|$))/i;

function lookup(environment: InferInput['environment'], name: string) {
  const key = Object.keys(environment).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : environment[key];
}

/** 展开环境变量与 ~；遇到未知变量时整体放弃，返回 null。 */
function expand(token: Token, dialect: 'pwsh' | 'cmd', environment: InferInput['environment']) {
  let unknown = false;
  const value = (name: string) => {
    const found = lookup(environment, name);
    if (found === undefined) unknown = true;
    return found ?? '';
  };
  let text = token.text;
  if (dialect === 'cmd')
    text = text.replace(/%([A-Za-z_][\w()]*)%/g, (_, name: string) => value(name));
  else if (!token.literal)
    text = text
      .replace(/\$\{env:(\w+)\}/gi, (_, name: string) => value(name))
      .replace(/\$env:(\w+)/gi, (_, name: string) => value(name))
      .replace(/^\$HOME\b/i, () => value('USERPROFILE'));
  if (dialect === 'pwsh') text = text.replace(/^~(?=[\\/]|$)/, () => value('USERPROFILE'));
  return unknown || /\$\w|%\w+%/.test(text) ? null : text;
}

/** 去掉参数名前缀：-Path:C:\x、--out=C:\x、/OUT:C:\x。 */
function argumentValue(text: string) {
  return text.replace(/^-{1,2}[\w-]+[:=](?=.)/, '').replace(/^\/[A-Za-z]+:(?=.)/, '');
}

/** 通配符之后的部分不可确定，只保留已确定的目录。 */
function beforeWildcard(path: string) {
  const index = path.search(/[*?]/);
  if (index < 0) return path;
  const prefix = path.slice(0, index);
  return /[\\/]$/.test(prefix) ? prefix : win32.dirname(prefix);
}

export interface InferInput {
  command: string;
  dialect: ShellDialect;
  cwd: string;
  /** 命令实际拿到的环境，用于展开 %VAR%、$env:VAR、~。 */
  environment: Readonly<Record<string, string | undefined>>;
}

export function inferPaths(input: InferInput): InferredCommandPath[] {
  if (input.dialect === 'bash' || input.dialect === 'zsh') return inferPosixPaths(input);
  if (input.dialect !== 'pwsh' && input.dialect !== 'cmd') return [];
  const dialect = input.dialect;
  const results = new Map<string, InferredCommandPath>();
  for (const statement of tokenize(input.command, dialect)) {
    const name = (statement[0]?.text ?? '').toLowerCase();
    const writeAll = (dialect === 'pwsh' ? POWERSHELL_WRITE_ALL : CMD_WRITE_ALL).has(name);
    const copy = (dialect === 'pwsh' ? POWERSHELL_COPY : CMD_COPY).has(name);
    const found: { token: Token; path: string; destination: boolean }[] = [];
    for (let i = 0; i < statement.length; i++) {
      const token = statement[i]!;
      if (token.text.includes('://')) continue;
      const candidate = { ...token, text: argumentValue(token.text) };
      if (!PATH_START.test(candidate.text)) continue;
      const expanded = expand(candidate, dialect, input.environment);
      if (!expanded) continue;
      const previous = statement[i - 1]?.text.toLowerCase();
      found.push({
        token,
        path: win32.resolve(input.cwd, beforeWildcard(expanded)),
        destination: previous === '-destination' || /^-destination[:=]/i.test(token.text),
      });
    }
    const hasDestination = found.some((f) => f.destination);
    found.forEach((item, index) => {
      const write =
        item.token.redirect === 'write' ||
        writeAll ||
        (copy &&
          (hasDestination ? item.destination : index === found.length - 1 && found.length > 1));
      const mode = write ? 'write' : 'read';
      const key = `${item.path.toLowerCase()}|${mode}`;
      if (!results.has(key))
        results.set(key, { path: item.path, mode, evidence: item.token.text.slice(0, 200) });
    });
  }
  return [...results.values()];
}
