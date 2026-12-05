import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import { randomUUID } from 'node:crypto';
import type {
  PluginConnections,
  ConnectionHttpRequest,
  ConnectionHttpResponse,
} from '@limea/plugin-api';
import { ConnectionError, type Registration } from '../../shared/contracts/connections.ts';
import type {
  ConnectionRecord,
  ConnectionRunBinding,
  ConnectionStore,
} from '../ports/connection-store.ts';
import { canonicalGmailWrite, checkGmailRead, gmailOrigin } from './providers/gmail-operations.ts';
import { groupConnectorByRegistration } from './providers/group-connector-tools.ts';
import {
  canonicalGithubWrite,
  checkGithubRead,
  githubOrigin,
} from './providers/github-operations.ts';
import {
  canonicalTodoistWrite,
  checkTodoistRead,
  todoistOrigin,
} from './providers/todoist-operations.ts';
import {
  canonicalDida365Write,
  checkDida365Read,
  dida365Origin,
} from './providers/dida365-operations.ts';
import {
  baiduNetdiskOrigin,
  canonicalBaiduNetdiskWrite,
  checkBaiduNetdiskRead,
} from './providers/baidu-netdisk-operations.ts';
import { checkCredentialRequest } from './credential-request.ts';
import { canonicalNotionWrite } from './providers/notion-write.ts';

export interface ConnectionScope {
  runId: string;
  sessionId: string;
  executionId: string;
  signal: AbortSignal;
  pluginAccessAllowed?: () => boolean;
}

export type ConnectionWriter = (
  input:
    | ReturnType<typeof canonicalNotionWrite>
    | ReturnType<typeof canonicalGithubWrite>
    | ReturnType<typeof canonicalTodoistWrite>
    | ReturnType<typeof canonicalDida365Write>
    | ReturnType<typeof canonicalBaiduNetdiskWrite>,
  token: string,
  signal: AbortSignal,
  beforeDispatch: () => void,
  validateGroupDispatch?: () => Promise<void>,
) => Promise<ConnectionHttpResponse>;

export function createConnectionCapability(options: {
  registration: Registration;
  scope: ConnectionScope;
  permissionSet: ConnectionRunBinding['permissionSet'];
  store: Pick<
    ConnectionStore,
    | 'beginConnectionRead'
    | 'finishConnectionRead'
    | 'beginConnectionWrite'
    | 'finishConnectionWrite'
  >;
  read(
    input: ConnectionHttpRequest,
    token: string,
    signal: AbortSignal,
  ): Promise<ConnectionHttpResponse>;
  write?: ConnectionWriter;
  now(): number;
  assertScope(): Promise<ConnectionRecord>;
  refresh(): Promise<void>;
  accessToken(connection: ConnectionRecord): Promise<string>;
  accessSignal(): AbortSignal;
  hasActiveRefresh(connectionId: string): boolean;
  hasUnsettledRefresh(connectionId: string): boolean;
  markReauthorizationRequired(connection: ConnectionRecord, error: string): Promise<void>;
}): PluginConnections {
  const { registration, scope } = options;
  const google = registration === 'google';
  const github = registration === 'github';
  const todoist = registration === 'todoist';
  const dida365 = registration === 'dida365';
  const baiduNetdisk = registration === 'baidu-netdisk';
  const group = isTeamGroupSessionId(scope.sessionId);
  const validateGroupDispatch = group
    ? async () => {
        await options.assertScope();
      }
    : undefined;
  let calls = 0;
  const assertPluginAccess = () => {
    if (scope.pluginAccessAllowed?.() === false)
      throw new ConnectionError('connection-access-denied');
  };
  async function write(input: ConnectionHttpRequest, url: URL): Promise<ConnectionHttpResponse> {
    if (
      !options.write ||
      options.permissionSet !==
        (github
          ? 'github-repository'
          : google
            ? 'gmail-modify'
            : todoist
              ? 'todoist-read-write'
              : dida365
                ? 'dida365-read-write'
                : baiduNetdisk
                  ? 'baidu-netdisk-read-write'
                  : 'notion-read-write') ||
      url.origin !==
        (github
          ? githubOrigin
          : google
            ? gmailOrigin
            : todoist
              ? todoistOrigin
              : dida365
                ? dida365Origin
                : baiduNetdisk
                  ? baiduNetdiskOrigin
                  : 'https://api.notion.com') ||
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      Object.keys(input.headers ?? {}).some(
        (key) =>
          !(
            google || github || todoist || dida365 || baiduNetdisk
              ? ['content-type']
              : ['content-type', 'notion-version']
          ).includes(key.toLowerCase()),
      )
    )
      throw new ConnectionError('connection-write-denied');
    let body: unknown;
    try {
      body = input.body === undefined ? undefined : JSON.parse(input.body);
    } catch {
      throw new ConnectionError('connection-invalid-write');
    }
    const operation = (
      github
        ? canonicalGithubWrite
        : google
          ? canonicalGmailWrite
          : todoist
            ? canonicalTodoistWrite
            : dida365
              ? canonicalDida365Write
              : baiduNetdisk
                ? canonicalBaiduNetdiskWrite
                : canonicalNotionWrite
    )({
      method: input.method,
      path: url.pathname,
      ...(body === undefined ? {} : { body }),
    });
    if (++calls > 16) throw new ConnectionError('connection-read-budget');
    let c = await options.assertScope();
    if (
      (google || github || todoist || baiduNetdisk) &&
      c.expiryKnowledge === 'known' &&
      c.expiresAt !== null &&
      c.expiresAt <= options.now() + 60_000
    ) {
      await options.refresh();
      c = await options.assertScope();
    }
    if (
      (c.expiryKnowledge === 'known' &&
        c.expiresAt !== null &&
        c.expiresAt <= options.now() + 60_000) ||
      options.hasUnsettledRefresh(c.id)
    )
      throw new ConnectionError('connection-refresh-pending');
    const token = await options.accessToken(c);
    const signal = AbortSignal.any([scope.signal, options.accessSignal()]);
    signal.throwIfAborted();
    try {
      await options.store.beginConnectionWrite({
        registration,
        runId: scope.runId,
        sessionId: scope.sessionId,
        executionId: scope.executionId,
        connectionId: c.id,
        generation: c.generation,
        method: operation.method,
        path: operation.path,
        hash: operation.hash,
        createdAt: options.now(),
        ...(c.identity.workspaceId ? { workspaceId: c.identity.workspaceId } : {}),
        ...((c.identity.emailAddress ?? c.identity.workspaceName)
          ? { workspaceName: c.identity.emailAddress ?? c.identity.workspaceName }
          : {}),
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'detail' in error &&
        error.detail &&
        typeof error.detail === 'object' &&
        'code' in error.detail &&
        error.detail.code === 'connection-write-unknown'
      )
        throw new ConnectionError('connection-write-unknown');
      if (
        error &&
        typeof error === 'object' &&
        'detail' in error &&
        error.detail &&
        typeof error.detail === 'object' &&
        'code' in error.detail &&
        error.detail.code === 'connection-write-in-progress'
      )
        throw new ConnectionError('connection-write-in-progress');
      throw error;
    }
    let dispatched = false;
    try {
      signal.throwIfAborted();
      const beforeDispatch = await options.assertScope();
      if (
        beforeDispatch.credentialVersion !== c.credentialVersion ||
        (beforeDispatch.expiryKnowledge === 'known' &&
          beforeDispatch.expiresAt !== null &&
          beforeDispatch.expiresAt <= options.now() + 60_000) ||
        options.hasUnsettledRefresh(c.id)
      )
        throw new ConnectionError('connection-refresh-pending');
      assertPluginAccess();
      const result = await options.write(
        operation,
        token,
        signal,
        () => {
          assertPluginAccess();
          dispatched = true;
        },
        validateGroupDispatch,
      );
      signal.throwIfAborted();
      await options.store.finishConnectionWrite({
        executionId: scope.executionId,
        status: 'completed',
        code: null,
      });
      return result;
    } catch (error) {
      const rejected =
        error instanceof ConnectionError &&
        ((!dispatched &&
          ['connection-refresh-pending', 'connection-access-denied'].includes(error.code)) ||
          (dispatched &&
            [
              'connection-invalid-write',
              ...(google || github || todoist || dida365 || baiduNetdisk
                ? ['connection-write-rejected']
                : []),
              'connection-reauthorization-required',
              'connection-capability-denied',
              'connection-object-unavailable',
              'connection-rate-limited',
            ].includes(error.code)));
      try {
        await options.store.finishConnectionWrite({
          executionId: scope.executionId,
          status: rejected || (group && !dispatched) ? 'failed' : 'unknown',
          code: rejected
            ? error.code
            : group && !dispatched
              ? 'connection-not-sent'
              : 'connection-write-unknown',
        });
      } catch {
        if (dispatched) throw new ConnectionError('connection-write-unknown');
        throw error;
      }
      if (rejected && error.code === 'connection-reauthorization-required')
        await options.markReauthorizationRequired(c, error.code);
      if (rejected) throw error;
      if (dispatched) throw new ConnectionError('connection-write-unknown');
      throw error;
    }
  }

  async function read(input: ConnectionHttpRequest): Promise<ConnectionHttpResponse> {
    const kind = github
      ? checkGithubRead(input)
      : google
        ? checkGmailRead(input)
        : todoist
          ? checkTodoistRead(input)
          : dida365
            ? checkDida365Read(input)
            : baiduNetdisk
              ? checkBaiduNetdiskRead(input)
              : checkCredentialRequest(input);
    if (++calls > 16) throw new ConnectionError('connection-read-budget');
    const accessSignal = options.accessSignal();
    let c = await options.assertScope();
    if (
      c.expiryKnowledge === 'known' &&
      c.expiresAt !== null &&
      c.expiresAt <= options.now() + 60_000
    ) {
      await options.refresh();
      c = await options.assertScope();
    }
    if (options.hasActiveRefresh(c.id)) throw new ConnectionError('connection-refresh-pending');
    const token = await options.accessToken(c),
      version = c.credentialVersion;
    const signal = AbortSignal.any([scope.signal, accessSignal]);
    const readId = randomUUID();
    if (group && input.method !== 'GET' && input.method !== 'POST')
      throw new ConnectionError('connection-read-denied');
    const groupUrl = group ? new URL(input.url) : undefined;
    const canonicalBody =
      group && registration === 'notion' && input.method === 'POST'
        ? (JSON.parse(input.body ?? '{}') as unknown)
        : undefined;
    const canonicalBodyText =
      canonicalBody !== undefined ? JSON.stringify(canonicalBody) : undefined;
    await options.store.beginConnectionRead({
      registration,
      id: readId,
      runId: scope.runId,
      sessionId: scope.sessionId,
      executionId: scope.executionId,
      connectionId: c.id,
      generation: c.generation,
      operation: kind,
      ...(groupUrl
        ? {
            groupRead: {
              method: input.method as 'GET' | 'POST',
              path: groupUrl.pathname + groupUrl.search,
              ...(canonicalBody !== undefined ? { body: canonicalBody } : {}),
            },
          }
        : {}),
      createdAt: options.now(),
    });
    try {
      signal.throwIfAborted();
      assertPluginAccess();
      if (validateGroupDispatch) await validateGroupDispatch();
      signal.throwIfAborted();
      assertPluginAccess();
      const dispatchInput =
        canonicalBodyText !== undefined ? { ...input, body: canonicalBodyText } : input;
      const result = await options.read(dispatchInput, token, signal);
      signal.throwIfAborted();
      assertPluginAccess();
      const after = await options.assertScope();
      if (after.credentialVersion !== version)
        throw new ConnectionError('connection-access-denied');
      const groupHits =
        group && groupUrl
          ? groupConnectorByRegistration(registration)?.extractHits?.(
              groupUrl.pathname,
              groupUrl.searchParams,
              result,
            )
          : undefined;
      await options.store.finishConnectionRead({
        id: readId,
        status: 'completed',
        code: null,
        ...(groupHits ? { groupHits } : {}),
      });
      signal.throwIfAborted();
      if ((await options.assertScope()).credentialVersion !== version)
        throw new ConnectionError('connection-access-denied');
      signal.throwIfAborted();
      assertPluginAccess();
      return result;
    } catch (e) {
      await options.store.finishConnectionRead({
        id: readId,
        status: 'failed',
        code: e instanceof ConnectionError ? e.code : 'connection-operation-failed',
      });
      if (e instanceof ConnectionError && e.code === 'connection-reauthorization-required')
        await options.markReauthorizationRequired(c, e.code);
      throw e;
    }
  }

  async function request(input: ConnectionHttpRequest): Promise<ConnectionHttpResponse> {
    // The plugin retains its request object while the host awaits permission and credentials.
    if (group) input = { ...input, ...(input.headers ? { headers: { ...input.headers } } : {}) };
    const url = new URL(input.url);
    if (input.provider !== registration) throw new ConnectionError('connection-access-denied');
    assertPluginAccess();
    const isRead =
      input.method === 'GET' ||
      (input.method === 'POST' &&
        (url.pathname === '/v1/search' ||
          /^\/v1\/data_sources\/[a-f0-9-]+\/query$/i.test(url.pathname)));
    return isRead ? read(input) : write(input, url);
  }

  return { request };
}
