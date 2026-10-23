import type { ParseKeys } from 'i18next';
import type { GitActionResult, GitErrorCode } from '../../../../../shared/contracts/git';

/**
 * git 动作失败时的用户可读文案。
 *
 * 应用自己的分类走 i18n；git 原生报错作为细节附在后面——它是英文原文，
 * 但那是诊断信息，翻译反而会让用户搜不到。
 */
const MESSAGES = {
  'git-unavailable': 'chat.statusPanel.gitErrorUnavailable',
  'not-a-repository': 'chat.statusPanel.gitErrorNotRepository',
  'unresolved-conflicts': 'chat.statusPanel.gitErrorUnresolved',
  'no-push-remote': 'chat.statusPanel.gitErrorNoRemote',
  'nothing-to-commit': 'chat.statusPanel.gitErrorNothingToCommit',
  'auth-failed': 'chat.statusPanel.gitErrorAuth',
  'command-failed': 'chat.statusPanel.gitErrorCommand',
  'command-timeout': 'chat.statusPanel.gitErrorTimeout',
  'workspace-denied': 'chat.statusPanel.gitErrorDenied',
} as const satisfies Record<GitErrorCode, ParseKeys<'shell'>>;

export function gitErrorText(
  t: (key: ParseKeys<'shell'>) => string,
  code: GitErrorCode | null,
): string {
  const key: ParseKeys<'shell'> = code ? MESSAGES[code] : 'chat.statusPanel.gitErrorCommand';
  return t(key);
}

export function gitErrorMessage(
  t: (key: ParseKeys<'shell'>) => string,
  result: Pick<GitActionResult, 'error' | 'errorCode'>,
): string {
  const message = gitErrorText(t, result.errorCode);
  // 分隔符用半角冒号，中英界面都不别扭。
  return result.error ? `${message}: ${result.error}` : message;
}
