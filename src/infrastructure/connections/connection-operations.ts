import { isNotionWriteTool, resolveNotionToolWrite } from './notion-operations.ts';
import { isGmailWriteTool, resolveGmailToolWrite } from './gmail-operations.ts';
export const isConnectionWriteTool = (name: string) =>
  isNotionWriteTool(name) || isGmailWriteTool(name);
export const resolveConnectionToolWrite = (name: string, input: unknown) =>
  isGmailWriteTool(name) ? resolveGmailToolWrite(name, input) : resolveNotionToolWrite(name, input);
