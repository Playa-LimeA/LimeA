import { isNotionWriteTool, resolveNotionToolWrite } from './notion-operations.ts';
import { isGmailWriteTool, resolveGmailToolWrite } from './gmail-operations.ts';
import { isGithubWriteTool, resolveGithubToolWrite } from './github-operations.ts';
export const isConnectionWriteTool = (name: string) =>
  isNotionWriteTool(name) || isGmailWriteTool(name) || isGithubWriteTool(name);
export const connectionWriteRegistration = (name: string) =>
  isGithubWriteTool(name) ? 'github' : isGmailWriteTool(name) ? 'google' : 'notion';
export const resolveConnectionToolWrite = (name: string, input: unknown) =>
  isGithubWriteTool(name)
    ? resolveGithubToolWrite(name, input)
    : isGmailWriteTool(name)
      ? resolveGmailToolWrite(name, input)
      : resolveNotionToolWrite(name, input);
