import { posix } from 'node:path';
import type { InferredCommandPath } from '../../shared/contracts/commands.ts';

// POSIX shell（bash/zsh）的路径推断：只在命令被沙箱拦截后运行，用来填写批准卡。
// 不追踪变量赋值、命令替换与函数，不解析脚本文件内部；漏判由沙箱兜底。

interface Token {
  text: string;
  /** 含单引号或命令替换等无法确定的部分时为 false，不参与推断。 */
  certain: boolean;
  redirect?: 'read' | 'write';
}

const WRITE_ALL = new Set([
  'touch',
  'mkdir',
  'rm',
  'rmdir',
  'truncate',
  'shred',
  'unlink',
  'chmod',
  'chown',
  'ln',
]);
const COPY = new Set(['cp', 'mv', 'rsync', 'install']);
/** 所有路径参数都是写入目标（tee 写文件，dd 只看 of=）。 */
const TEE = 'tee';

function tokenize(command: string): Token[][] {
  const statements: Token[][] = [];
  let tokens: Token[] = [];
  let text = '';
  let started = false;
  let certain = true;
  let quote: '"' | "'" | null = null;
  let redirect: Token['redirect'];
  const flush = () => {
    if (started) {
      tokens.push({ text, certain, ...(redirect ? { redirect } : {}) });
      redirect = undefined;
    }
    text = '';
    started = false;
    certain = true;
  };
  const endStatement = () => {
    flush();
    if (tokens.length) statements.push(tokens);
    tokens = [];
    redirect = undefined;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      else text += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === '\\' && i + 1 < command.length && /["\\$`]/.test(command[i + 1]!))
        text += command[++i];
      else {
        if (char === '`' || (char === '$' && command[i + 1] === '(')) certain = false;
        text += char;
      }
      continue;
    }
    if (char === '\\' && i + 1 < command.length) {
      if (command[i + 1] !== '\n') text += command[i + 1];
      i++;
      started = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === '#' && !started) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
      continue;
    }
    if (
      char === ';' ||
      char === '|' ||
      char === '&' ||
      char === '\n' ||
      char === '(' ||
      char === ')'
    ) {
      // `&>`、`>&` 是重定向而不是后台执行。
      if (char === '&' && command[i + 1] === '>') {
        flush();
        i++;
        while (command[i + 1] === '>') i++;
        redirect = 'write';
        continue;
      }
      endStatement();
      while (command[i + 1] === char) i++;
      continue;
    }
    if (char === '>' || char === '<') {
      // 2>、1>> 中的文件描述符编号属于重定向符本身。
      if (started && /^\d+$/.test(text)) {
        text = '';
        started = false;
      } else flush();
      while (command[i + 1] === '>') i++;
      if (command[i + 1] === '&') {
        // 2>&1：复制描述符，不是文件。
        i++;
        while (i + 1 < command.length && /[\d-]/.test(command[i + 1]!)) i++;
        continue;
      }
      if (command[i + 1] === '(') continue; // 进程替换 <(...)
      redirect = char === '>' ? 'write' : 'read';
      continue;
    }
    if (/\s/.test(char)) {
      flush();
      continue;
    }
    if (char === '`' || (char === '$' && command[i + 1] === '(')) certain = false;
    text += char;
    started = true;
  }
  endStatement();
  return statements;
}

const PATH_START = /^(?:\/|~(?:\/|$)|\$HOME\b|\$\{HOME\}|\.\.(?:\/|$))/;

/** 展开 ~、$HOME 与 ${VAR}/$VAR；遇到未知变量时放弃，返回 null。 */
function expand(text: string, environment: Readonly<Record<string, string | undefined>>) {
  let unknown = false;
  const value = (name: string) => {
    const found = environment[name];
    if (found === undefined) unknown = true;
    return found ?? '';
  };
  const expanded = text
    .replace(/^~(?=\/|$)/, () => value('HOME'))
    .replace(/\$\{(\w+)\}/g, (_, name: string) => value(name))
    .replace(/\$([A-Za-z_]\w*)/g, (_, name: string) => value(name));
  return unknown || expanded.includes('$') ? null : expanded;
}

/** 去掉参数名前缀：--output=/x、of=/x。 */
function argumentValue(text: string) {
  return text.replace(/^-{1,2}[\w-]+=(?=.)/, '').replace(/^(?:if|of)=(?=.)/, '');
}

function beforeWildcard(path: string) {
  const index = path.search(/[*?[]/);
  if (index < 0) return path;
  const prefix = path.slice(0, index);
  return prefix.endsWith('/') ? prefix : posix.dirname(prefix);
}

export function inferPosixPaths(input: {
  command: string;
  cwd: string;
  environment: Readonly<Record<string, string | undefined>>;
}): InferredCommandPath[] {
  const results = new Map<string, InferredCommandPath>();
  for (let statement of tokenize(input.command)) {
    // 跳过开头的变量赋值与 sudo/env 等前缀命令。
    while (statement.length && /^[A-Za-z_]\w*=/.test(statement[0]!.text) && !statement[0]!.redirect)
      statement = statement.slice(1);
    if (['sudo', 'env', 'command', 'exec', 'nohup', 'time'].includes(statement[0]?.text ?? ''))
      statement = statement.slice(1);
    const name = posix.basename(statement[0]?.text ?? '');
    const found: { token: Token; path: string; dd: boolean }[] = [];
    for (const token of statement) {
      if (!token.certain || token.text.includes('://')) continue;
      const raw = argumentValue(token.text);
      if (!PATH_START.test(raw) && !raw.startsWith('$')) continue;
      const expanded = expand(raw, input.environment);
      if (!expanded || !/^(?:\/|\.\.(?:\/|$))/.test(expanded)) continue;
      found.push({
        token,
        path: posix.resolve(input.cwd, beforeWildcard(expanded)),
        dd: /^of=/.test(token.text),
      });
    }
    const commandArgs = found.filter((item) => item.token !== statement[0]);
    commandArgs.forEach((item, index) => {
      const write =
        item.token.redirect === 'write' ||
        (!item.token.redirect &&
          (WRITE_ALL.has(name) ||
            name === TEE ||
            item.dd ||
            (COPY.has(name) && index === commandArgs.length - 1 && commandArgs.length > 1)));
      const mode = write ? 'write' : 'read';
      const key = `${item.path}|${mode}`;
      if (!results.has(key))
        results.set(key, { path: item.path, mode, evidence: item.token.text.slice(0, 200) });
    });
  }
  return [...results.values()];
}
