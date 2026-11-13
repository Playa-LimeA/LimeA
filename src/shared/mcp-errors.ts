import { ZodError } from 'zod';

/** Only these stable codes may reach the desktop; raw errors can contain credentials. */
const errorKeys = {
  'mcp-config-changed': 'mcp.errors.configChanged',
  'mcp-connect-failed': 'mcp.errors.connectFailed',
  'mcp-disconnected': 'mcp.errors.disconnected',
  'mcp-public-network-required': 'mcp.errors.publicNetworkRequired',
  'mcp-invalid-url': 'mcp.errors.invalidUrl',
  'mcp-transport-unsupported': 'mcp.errors.transportUnsupported',
  'mcp-vault-unavailable': 'mcp.errors.vaultUnavailable',
  'mcp-write-blocked': 'mcp.errors.writeBlocked',
  'mcp-result-unknown': 'mcp.errors.resultUnknown',
  'mcp-review-cancelled': 'mcp.errors.reviewCancelled',
  'mcp-resolution-stale': 'mcp.errors.resolutionStale',
  'mcp-too-many-tools': 'mcp.errors.tooManyTools',
  'mcp-invalid-input': 'mcp.errors.invalidInput',
  'mcp-operation-failed': 'mcp.errors.operationFailed',
  'mcp-load-failed': 'mcp.errors.loadFailed',
  'mcp-invalid-json': 'mcp.errors.invalidJson',
  'mcp-import-too-large': 'mcp.errors.importTooLarge',
  'mcp-redirect-denied': 'mcp.errors.redirectDenied',
  'mcp-invalid-header': 'mcp.errors.invalidHeader',
  'mcp-headers-too-large': 'mcp.errors.headersTooLarge',
  'mcp-definition-too-large': 'mcp.errors.definitionTooLarge',
  'mcp-message-too-large': 'mcp.errors.messageTooLarge',
  'mcp-call-failed': 'mcp.errors.callFailed',
  'mcp-credential-mismatch': 'mcp.errors.credentialMismatch',
  'mcp-duplicate-dispatch': 'mcp.errors.duplicateDispatch',
  'mcp-endpoint-changed': 'mcp.errors.endpointChanged',
  'mcp-notifications-unavailable': 'mcp.errors.notificationsUnavailable',
  'mcp-remote-schema-denied': 'mcp.errors.remoteSchemaDenied',
  'mcp-server-error': 'mcp.errors.serverError',
  'mcp-server-missing': 'mcp.errors.serverMissing',
  'mcp-unavailable': 'mcp.errors.unavailable',
  'mcp-approval-denied': 'mcp.errors.approvalDenied',
} as const;

type McpErrorCode = keyof typeof errorKeys;
function isMcpErrorCode(value: unknown): value is McpErrorCode {
  return typeof value === 'string' && Object.hasOwn(errorKeys, value);
}

export function mcpErrorKey(code: string) {
  return isMcpErrorCode(code) ? errorKeys[code] : errorKeys['mcp-operation-failed'];
}

export function mcpErrorCode(error: unknown): McpErrorCode {
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    if (isMcpErrorCode(issue?.message)) return issue.message;
    if (issue?.path[0] === 'url') return 'mcp-invalid-url';
    if (issue?.path[0] === 'headers') return 'mcp-invalid-header';
    return 'mcp-invalid-input';
  }
  if (error instanceof SyntaxError) return 'mcp-invalid-json';
  if (error instanceof Error) {
    if ('code' in error && isMcpErrorCode(error.code)) return error.code;
    if (isMcpErrorCode(error.message)) return error.message;
  }
  return 'mcp-operation-failed';
}
