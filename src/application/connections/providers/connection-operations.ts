import { isNotionWriteTool, resolveNotionToolWrite } from './notion-operations.ts';
import { isGmailWriteTool, resolveGmailToolWrite } from './gmail-operations.ts';
import { isGithubWriteTool, resolveGithubToolWrite } from './github-operations.ts';
import { isTodoistWriteTool, resolveTodoistToolWrite } from './todoist-operations.ts';
import { isDida365WriteTool, resolveDida365ToolWrite } from './dida365-operations.ts';
import {
  isBaiduNetdiskWriteTool,
  resolveBaiduNetdiskToolWrite,
} from './baidu-netdisk-operations.ts';
export const isConnectionWriteTool = (name: string) =>
  isNotionWriteTool(name) ||
  isGmailWriteTool(name) ||
  isGithubWriteTool(name) ||
  isTodoistWriteTool(name) ||
  isDida365WriteTool(name) ||
  isBaiduNetdiskWriteTool(name);
export const connectionWriteRegistration = (name: string) =>
  isGithubWriteTool(name)
    ? 'github'
    : isGmailWriteTool(name)
      ? 'google'
      : isTodoistWriteTool(name)
        ? 'todoist'
        : isDida365WriteTool(name)
          ? 'dida365'
          : isBaiduNetdiskWriteTool(name)
            ? 'baidu-netdisk'
            : 'notion';
export const resolveConnectionToolWrite = (name: string, input: unknown) =>
  isGithubWriteTool(name)
    ? resolveGithubToolWrite(name, input)
    : isGmailWriteTool(name)
      ? resolveGmailToolWrite(name, input)
      : isTodoistWriteTool(name)
        ? resolveTodoistToolWrite(name, input)
        : isDida365WriteTool(name)
          ? resolveDida365ToolWrite(name, input)
          : isBaiduNetdiskWriteTool(name)
            ? resolveBaiduNetdiskToolWrite(name, input)
            : resolveNotionToolWrite(name, input);
