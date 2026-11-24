import { createHash } from 'node:crypto';

/** 工作区新会话以首个请求键确定身份，重试和重启核对共用。 */
export function sessionIdForRequest(requestKey: string): string {
  return `session-${createHash('sha256').update(requestKey).digest('hex').slice(0, 40)}`;
}
