import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type {
  PluginConnections,
  ConnectionHttpRequest,
  ConnectionHttpResponse,
} from '@limea/plugin-api';
import type { GithubDeviceProvider } from './github-device.ts';
import {
  createConnectionCapability,
  type ConnectionScope,
  type ConnectionWriter,
} from './connection-capability.ts';
import {
  ConnectionError,
  NOTION_GATEWAY,
  GMAIL_PLUGIN_ID,
  GITHUB_PLUGIN_ID,
  GITHUB_INSTALL_URL,
  GITHUB_AUTHORIZATIONS_URL,
  type Registration,
  NOTION_PLUGIN_ID,
  connectionActionSchema,
  connectionRequestSchema,
  connectionViewSchema,
  type ConnectionHostRequest,
  type ConnectionHostReply,
  type ConnectionRequest,
  type ConnectionAction,
  type ConnectionSecretBinding,
} from '../../shared/contracts/connections.ts';
import {
  connectionTokenSchema,
  type ConnectionStore,
  type ConnectionState,
  type ConnectionRecord,
  type CredentialOperation,
} from '../ports/connection-store.ts';
import {
  activeAuthorizationStatuses,
  createConnectionAuthorization,
  type AuthorizationFlow,
  type AuthorizationSecret,
} from './connection-authorization.ts';
import {
  createGatewayTransactions,
  type GatewayClient,
  type GatewayReply,
} from './gateway-client.ts';

export interface ConnectorPlugin {
  installationId: string;
  digest: string;
  active: boolean;
  name: string;
  permissionSet?: 'notion-read' | 'notion-read-write' | 'gmail-modify' | 'github-repository';
}
export type { ConnectionScope } from './connection-capability.ts';
export type { NotionRead } from '../../shared/contracts/connections.ts';
type OperationSecret = {
  verifier: string;
  request: Record<string, unknown>;
};
const activeOp = (s: string) => ['planned', 'in_flight', 'committed'].includes(s);
const code = (e: unknown) =>
  e instanceof ConnectionError ? e.code : 'connection-operation-failed';
const proof = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
export function createConnectionService(options: {
  registration?: Registration;
  store: ConnectionStore;
  host(request: ConnectionHostRequest): Promise<ConnectionHostReply>;
  gateway: GatewayClient;
  github?: GithubDeviceProvider;
  plugin(): ConnectorPlugin | null;
  isRunActive(runId: string, sessionId: string): Promise<boolean>;
  read(
    input: ConnectionHttpRequest,
    token: string,
    signal: AbortSignal,
  ): Promise<ConnectionHttpResponse>;
  write?: ConnectionWriter;
  now?: () => number;
  pollMs?: number;
}) {
  const registration = options.registration ?? 'notion';
  const google = registration === 'google';
  const github = registration === 'github';
  const permissionSet = github ? 'github-repository' : google ? 'gmail-modify' : 'notion-read';
  const gateway = createGatewayTransactions(options.gateway, registration);
  const parseToken = (raw: unknown) => {
    const token = connectionTokenSchema.parse(raw);
    if (token.requestedPermissionSet !== permissionSet)
      throw new ConnectionError('connection-gateway-invalid');
    return token;
  };
  const binding = (
    id: string,
    generation: number,
    version: number,
    purpose: ConnectionSecretBinding['purpose'],
  ): ConnectionSecretBinding => ({
    gateway: github ? 'https://github.com' : NOTION_GATEWAY,
    registration,
    id,
    generation,
    version,
    purpose,
  });

  const now = options.now ?? Date.now;
  let state: ConnectionState;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let driving: Promise<void> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let reads = new AbortController();
  const revokedInstallations = new Set<string>();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  };
  const save = async (next: ConnectionState) => {
    if (closed) throw new ConnectionError('connection-closed');
    state = await options.store.saveConnectionState({
      registration,
      expectedRevision: state.revision,
      state: { ...next, revision: state.revision + 1 },
    });
  };
  const host = async (request: ConnectionHostRequest) => {
    const reply = await options.host(request);
    if (reply.ok === false) throw new ConnectionError(reply.code);
    return reply.value;
  };
  const seal = (b: ConnectionSecretBinding, value: unknown) =>
    host({ action: 'seal', binding: b, value: JSON.stringify(value) });
  const open = async <T>(b: ConnectionSecretBinding, ciphertext: string): Promise<T> =>
    JSON.parse(await host({ action: 'open', binding: b, ciphertext })) as T;
  const flowSecret = (f: AuthorizationFlow) =>
    open<AuthorizationSecret>(binding(f.id, 0, 0, 'authorization'), f.secret!);
  const sealFlowSecret = (id: string, value: AuthorizationSecret) =>
    seal(binding(id, 0, 0, 'authorization'), value);
  const opSecret = (o: CredentialOperation) =>
    open<OperationSecret>(binding(o.id, o.generation, o.credentialVersion, 'operation'), o.secret!);
  const tokenFor = async (c: ConnectionRecord) =>
    parseToken(
      await open(binding(c.id, c.generation, c.credentialVersion, 'credentials'), c.credentials!),
    );
  const revokeCredential = (token: ReturnType<typeof parseToken>) =>
    google ? (token.refreshToken ?? token.accessToken) : token.accessToken;
  const invalidateReads = () => {
    reads.abort();
    reads = new AbortController();
  };
  const pluginGrant = () => {
    const p = options.plugin(),
      c = state.current;
    return (
      p &&
      c &&
      p.active &&
      !revokedInstallations.has(p.installationId) &&
      state.grants.find(
        (g) =>
          g.installationId === p.installationId &&
          g.digest === p.digest &&
          g.connectionId === c.id &&
          g.generation === c.generation &&
          (g.permissionSet ?? 'notion-read') === (p.permissionSet ?? 'notion-read') &&
          g.allowed,
      )
    );
  };
  const view = () => {
    const c = state.current,
      f = state.authorization,
      p = options.plugin();
    const op = state.operations.find((o) => activeOp(o.status));
    return connectionViewSchema.parse({
      revision: state.revision,
      connection: c
        ? {
            id: c.id,
            generation: c.generation,
            status: c.status,
            workspaceName:
              c.identity.emailAddress ??
              c.identity.workspaceName ??
              (github ? 'GitHub' : google ? 'Gmail' : 'Notion'),
            userKnown: Boolean(c.identity.userId || c.identity.emailAddress),
            expiresAt: c.expiresAt,
            expiryKnowledge: c.expiryKnowledge,
            remoteRevocation: c.remoteRevocation,
            error: c.error,
          }
        : null,
      authorization: f
        ? {
            status: f.status,
            pending: Boolean(f.secret),
            ...(f.userCode ? { userCode: f.userCode } : {}),
            expiresAt: f.expiresAt,
            error: f.error,
          }
        : null,
      operation: op ? { kind: op.kind, status: op.status } : null,
      plugin: {
        installed: Boolean(p),
        active: p?.active ?? false,
        allowed: Boolean(pluginGrant()),
        name: p?.name ?? (github ? 'GitHub' : google ? 'Gmail' : 'Notion 只读'),
      },
    });
  };
  const planOperation = async (
    c: ConnectionRecord,
    token: string,
    kind: 'refresh' | 'revoke',
  ): Promise<CredentialOperation> => {
    const id = randomUUID(),
      createdAt = now(),
      p = proof();
    const secret = await seal(binding(id, c.generation, c.credentialVersion, 'operation'), {
      verifier: p.verifier,
      request: {
        protocolVersion: 1,
        requestId: id,
        createdAt,
        deliveryChallenge: p.challenge,
        operation: kind,
        token,
      },
    });
    return {
      id,
      connectionId: c.id,
      generation: c.generation,
      credentialVersion: c.credentialVersion,
      kind,
      status: 'planned',
      createdAt,
      secret,
      source: kind === 'refresh' ? c.credentials : null,
      remoteId: `t.${id}`,
      resultVersion: null,
      error: null,
    };
  };
  const postResult = async (o: CredentialOperation, secret: OperationSecret) => {
    const result = () =>
      gateway.post(
        `${gateway.resultPath}/token-operations/${o.remoteId}/result`,
        {
          deliveryVerifier: secret.verifier,
        },
        o.remoteId,
        o.kind,
      );
    // Missing records may be created only with the original persisted request, inside its freshness window.
    try {
      return await result();
    } catch (e) {
      if (
        !(e instanceof ConnectionError) ||
        e.code !== 'connection-record-unavailable' ||
        now() - o.createdAt > 10 * 60_000
      )
        throw e;
      const created = await gateway.post(
        gateway.creationPath + '/token-operations',
        secret.request,
        o.remoteId,
        o.kind,
      );
      return created.status === 'ready' ? result() : created;
    }
  };
  async function commitAuthorization(
    f: AuthorizationFlow,
    token: ReturnType<typeof parseToken>,
    resultVersion: string,
  ) {
    const credentials = await seal(binding(f.connectionId, 1, 1, 'credentials'), token);
    await serial(async () => {
      if (
        state.authorization?.id !== f.id ||
        !['preparing', 'authorizing'].includes(state.authorization.status)
      )
        return;
      const current: ConnectionRecord = {
        id: f.connectionId,
        generation: 1,
        credentialVersion: 1,
        status: 'connected',
        identity: token.identity,
        credentials,
        expiresAt: token.expiresAt,
        expiryKnowledge: token.expiryKnowledge,
        remoteRevocation: 'not_requested',
        error: null,
        createdAt: now(),
        updatedAt: now(),
      };
      const p = options.plugin();
      await save({
        ...state,
        current,
        grants:
          p?.active && !revokedInstallations.has(p.installationId)
            ? [
                {
                  installationId: p.installationId,
                  digest: p.digest,
                  connectionId: current.id,
                  generation: current.generation,
                  version: 1,
                  allowed: true,
                  ...(p.permissionSet && p.permissionSet !== 'notion-read'
                    ? { permissionSet: p.permissionSet }
                    : {}),
                },
              ]
            : [],
        authorization: {
          ...state.authorization,
          status: github ? 'completed' : 'persisted',
          ...(github ? { secret: null, userCode: undefined } : {}),
          resultVersion: resultVersion,
          error: null,
        },
      });
    });
  }
  const authorization = createConnectionAuthorization({
    registration,
    gateway,
    ...(options.github ? { github: options.github } : {}),
    now,
    parseToken,
    openSecret: flowSecret,
    sealSecret: sealFlowSecret,
    commit: commitAuthorization,
    update: (id, statuses, changes) =>
      serial(async () => {
        const flow = state.authorization;
        if (flow?.id !== id || !statuses.includes(flow.status)) return false;
        await save({ ...state, authorization: { ...flow, ...changes } });
        return true;
      }),
  });
  async function driveOperation(o: CredentialOperation) {
    if (!o.secret) return;
    if (github && o.status === 'in_flight') {
      await settleOperation(o, 'unknown');
      return;
    }
    const secret = await opSecret(o);
    if (o.status === 'committed') {
      const ack = github
        ? { status: 'acked' }
        : await gateway.post(
            `${gateway.resultPath}/token-operations/${o.remoteId}/ack`,
            { deliveryVerifier: secret.verifier, resultVersion: o.resultVersion },
            o.remoteId,
            o.kind,
          );
      if (ack.status !== 'acked') throw new ConnectionError('connection-ack-unconfirmed');
      await serial(async () => {
        await save({
          ...state,
          operations: state.operations.map((p) =>
            p.id === o.id ? { ...p, status: 'completed', secret: null, source: null } : p,
          ),
        });
      });
      return;
    }
    await serial(async () => {
      if (state.operations.some((p) => p.id === o.id && p.status === 'planned'))
        await save({
          ...state,
          operations: state.operations.map((p) =>
            p.id === o.id ? { ...p, status: 'in_flight' } : p,
          ),
        });
    });
    const reply: GatewayReply = github
      ? {
          protocolVersion: 1,
          id: o.remoteId,
          kind: o.kind,
          registrationId: 'github',
          gatewayId: 'limea-oauth-relay',
          registrationVersion: '1',
          status: 'ready',
          certainty: 'confirmed',
          expiresAt: now() + 600000,
          resultVersion: randomUUID(),
          result: {
            ...(await options.github!.refresh(String(secret.request['token']))),
            identity: state.current?.identity ?? {},
          },
        }
      : await postResult(o, secret);
    if (reply.status === 'ready') {
      if (!reply.resultVersion) throw new ConnectionError('connection-gateway-invalid');
      if (o.kind === 'revoke' && (reply.result as { revoked?: unknown })?.revoked !== true)
        throw new ConnectionError('connection-gateway-invalid');
      const token = o.kind === 'refresh' ? parseToken(reply.result) : null;
      const cipher = token
        ? await seal(
            binding(o.connectionId, o.generation, o.credentialVersion + 1, 'credentials'),
            token,
          )
        : null;
      await serial(async () => {
        const c = state.current;
        let current = c,
          extra: CredentialOperation[] = [];
        if (token) {
          if (
            c?.id === o.connectionId &&
            c.generation === o.generation &&
            c.credentialVersion === o.credentialVersion &&
            c.status !== 'disconnected'
          ) {
            if (
              (c.identity.workspaceId && c.identity.workspaceId !== token.identity.workspaceId) ||
              (c.identity.botId && c.identity.botId !== token.identity.botId) ||
              (github && c.identity.userId !== token.identity.userId) ||
              (c.identity.emailAddress &&
                token.identity.emailAddress &&
                c.identity.emailAddress !== token.identity.emailAddress)
            )
              throw new ConnectionError('connection-identity-mismatch');
            current = {
              ...c,
              status: 'connected',
              credentialVersion: c.credentialVersion + 1,
              credentials: cipher,
              identity: { ...c.identity, ...token.identity },
              expiresAt: token.expiresAt,
              expiryKnowledge: token.expiryKnowledge,
              error: null,
              updatedAt: now(),
            };
          } else {
            // A late refresh after disconnect is cleanup material only, never a live connection.
            const source = {
              ...c!,
              id: o.connectionId,
              generation: o.generation,
              credentialVersion: o.credentialVersion + 1,
            };
            if (!github) extra = [await planOperation(source, revokeCredential(token), 'revoke')];
          }
        } else if (c?.id === o.connectionId && c.status === 'disconnected')
          current = {
            ...c,
            remoteRevocation: state.operations.some(
              (p) => p.connectionId === c.id && p.kind === 'refresh' && p.status === 'unknown',
            )
              ? 'unknown'
              : 'confirmed',
          };
        await save({
          ...state,
          current,
          operations: [
            ...state.operations.map((p) =>
              p.id === o.id
                ? {
                    ...p,
                    status: 'committed' as const,
                    resultVersion: reply.resultVersion!,
                    error: null,
                  }
                : p,
            ),
            ...extra,
          ],
        });
      });
    } else if (['failed', 'unknown', 'expired', 'acked', 'cancelled'].includes(reply.status)) {
      await settleOperation(
        o,
        reply.status === 'failed' && reply.certainty === 'rejected' ? 'failed' : 'unknown',
      );
    }
  }
  async function settleOperation(o: CredentialOperation, status: 'failed' | 'unknown') {
    await serial(async () => {
      const c = state.current;
      if (o.status === 'committed') {
        await save({
          ...state,
          operations: state.operations.map((p) =>
            p.id === o.id
              ? {
                  ...p,
                  status: 'completed',
                  secret: null,
                  source: null,
                  error: 'connection-ack-unconfirmed',
                }
              : p,
          ),
        });
        return;
      }
      let extra: CredentialOperation[] = [];
      if (
        status === 'failed' &&
        o.kind === 'refresh' &&
        c?.id === o.connectionId &&
        c.status === 'disconnected' &&
        o.source
      ) {
        const old = {
          ...c,
          generation: o.generation,
          credentialVersion: o.credentialVersion,
          credentials: o.source,
        };
        try {
          extra = [await planOperation(old, revokeCredential(await tokenFor(old)), 'revoke')];
        } catch {
          /* keep remote cleanup unconfirmed */
        }
      }
      const current =
        c?.id === o.connectionId
          ? {
              ...c,
              status:
                c.status === 'disconnected' ? c.status : ('reauthorization_required' as const),
              remoteRevocation:
                c.status === 'disconnected'
                  ? extra.length
                    ? ('pending' as const)
                    : status
                  : c.remoteRevocation,
              error: `connection-${o.kind}-${status}`,
            }
          : c;
      await save({
        ...state,
        current,
        operations: [
          ...state.operations.map((p) =>
            p.id === o.id
              ? {
                  ...p,
                  status,
                  error: `connection-${o.kind}-${status}`,
                  secret: null,
                  source: null,
                }
              : p,
          ),
          ...extra,
        ],
      });
      invalidateReads();
    });
  }
  const schedule = () => {
    if (closed || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void drive();
    }, options.pollMs ?? 3000);
    timer.unref();
  };
  function drive(): Promise<void> {
    if (closed) return Promise.resolve();
    if (driving) return driving;
    driving = (async () => {
      try {
        await authorization.advance(state.authorization);
      } catch (e) {
        await serial(async () => {
          const f = state.authorization;
          if (!f?.secret) return;
          const disabled = github && code(e) === 'connection-device-disabled';
          const expired = disabled || now() > f.createdAt + 15 * 60_000;
          await save({
            ...state,
            authorization: {
              ...f,
              ...(expired
                ? {
                    status:
                      f.status === 'persisted'
                        ? 'completed'
                        : f.status === 'cancelled'
                          ? 'cancelled'
                          : disabled
                            ? 'failed'
                            : 'expired',
                    secret: null,
                    cancelConfirmed: true,
                  }
                : {}),
              error: code(e),
            },
          });
        });
      }
      for (const o of state.operations.filter((p) => activeOp(p.status))) {
        try {
          await driveOperation(o);
        } catch (e) {
          if (
            github ||
            now() - o.createdAt > 15 * 60_000 ||
            code(e) === 'connection-identity-mismatch'
          )
            await settleOperation(o, 'unknown');
          else
            await serial(async () => {
              await save({
                ...state,
                operations: state.operations.map((p) =>
                  p.id === o.id ? { ...p, error: code(e) } : p,
                ),
              });
            });
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        driving = undefined;
        if (
          !closed &&
          (state.authorization?.secret || state.operations.some((o) => activeOp(o.status)))
        )
          schedule();
      });
    return driving;
  }
  async function refresh() {
    await serial(async () => {
      const c = state.current;
      if (
        !c?.credentials ||
        c.status === 'disconnected' ||
        state.operations.some(
          (o) => o.connectionId === c.id && (activeOp(o.status) || o.status === 'unknown'),
        )
      )
        throw new ConnectionError('connection-refresh-unavailable');
      const token = await tokenFor(c);
      if (!token.refreshToken) throw new ConnectionError('connection-refresh-unavailable');
      const op = await planOperation(c, token.refreshToken, 'refresh');
      await save({
        ...state,
        operations: [...state.operations.filter((o) => activeOp(o.status)).slice(-28), op],
      });
    });
    await drive();
    if (
      (google || github) &&
      state.operations.some((op) => op.kind === 'refresh' && op.status === 'committed')
    )
      await drive();
  }
  async function assertScope(plugin: ConnectorPlugin, scope: ConnectionScope) {
    scope.signal.throwIfAborted();
    if (closed) throw new ConnectionError('connection-closed');
    const run = await options.store.getConnectionRun(scope.runId, registration);
    const running = await options.isRunActive(scope.runId, scope.sessionId);
    scope.signal.throwIfAborted();
    const p = options.plugin(),
      c = state.current,
      grant = pluginGrant();
    if (
      !run ||
      !p?.active ||
      p.installationId !== plugin.installationId ||
      p.digest !== plugin.digest ||
      !c ||
      c.status !== 'connected' ||
      !c.credentials ||
      !grant ||
      run.sessionId !== scope.sessionId ||
      run.connectionId !== c.id ||
      run.generation !== c.generation ||
      run.grantVersion !== grant.version ||
      run.installationId !== p.installationId ||
      run.digest !== p.digest ||
      (run.permissionSet ?? 'notion-read') !== (p.permissionSet ?? 'notion-read') ||
      !running
    )
      throw new ConnectionError('connection-access-denied');
    return c;
  }
  return {
    async initialize() {
      state = await options.store.getConnectionState(registration);
      await options.store.recoverConnectionReads();
      await options.store.recoverConnectionWrites();
      const p = options.plugin();
      if (
        state.grants.some(
          (g) =>
            g.allowed &&
            (!p?.active ||
              g.installationId !== p.installationId ||
              g.digest !== p.digest ||
              (g.permissionSet ?? 'notion-read') !== (p.permissionSet ?? 'notion-read')),
        )
      )
        await serial(async () => {
          await save({
            ...state,
            grants: state.grants.map((g) => ({ ...g, allowed: false, version: g.version + 1 })),
          });
        });
      schedule();
    },
    view,
    async requestForPlugin(raw: ConnectionRequest) {
      const input = connectionRequestSchema.parse(raw);
      const assertOwner = () => {
        const p = options.plugin();
        if (
          input.pluginId !==
            (github ? GITHUB_PLUGIN_ID : google ? GMAIL_PLUGIN_ID : NOTION_PLUGIN_ID) ||
          !p?.active ||
          p.digest !== input.digest ||
          p.installationId !== input.installationId
        )
          throw new ConnectionError('connection-access-denied');
      };
      assertOwner();
      if (
        input.request.action === 'grant' &&
        input.request.allowed &&
        (!input.request.expectedConnectionId || input.request.expectedGeneration === undefined)
      )
        throw new ConnectionError('connection-grant-unavailable');
      return this.request(input.request, assertOwner);
    },
    async request(raw: ConnectionAction, assertOwner = () => {}) {
      const input = connectionActionSchema.parse(raw);
      if (input.action === 'review-unknown') {
        const unknownWrites = await options.store.listUnresolvedConnectionWrites(registration);
        assertOwner();
        return connectionViewSchema.parse({ ...view(), unknownWrites });
      }
      if (input.action === 'resolve-unknown') {
        assertOwner();
        await options.store.resolveConnectionWrite({
          registration,
          executionId: input.executionId,
          resolvedAt: now(),
        });
        assertOwner();
        const unknownWrites = await options.store.listUnresolvedConnectionWrites(registration);
        return connectionViewSchema.parse({ ...view(), unknownWrites });
      }
      if (input.action === 'view') return view();
      if (input.action === 'manage' || input.action === 'install') {
        assertOwner();
        if (!github) throw new ConnectionError('connection-access-denied');
        await host({
          action: 'browse',
          registration,
          url: input.action === 'manage' ? GITHUB_AUTHORIZATIONS_URL : GITHUB_INSTALL_URL,
        });
        return view();
      }
      if (input.action === 'refresh') {
        await refresh();
        return view();
      }
      if (input.action === 'resume') {
        await drive();
        const f = state.authorization;
        if (f?.status === 'authorizing' && f.secret) {
          const secret = await flowSecret(f);
          assertOwner();
          if (secret.url) await host({ action: 'browse', registration, url: secret.url });
        }
        return view();
      }
      await serial(async () => {
        assertOwner();
        if (input.action === 'authorize') {
          if (
            (state.current && state.current.status !== 'disconnected') ||
            (state.authorization &&
              activeAuthorizationStatuses.includes(state.authorization.status))
          )
            throw new ConnectionError('connection-already-active');
          await host({ action: 'check' });
          const id = randomUUID(),
            createdAt = now(),
            p = proof();
          const secret = await sealFlowSecret(id, {
            verifier: p.verifier,
            request: {
              protocolVersion: 1,
              requestId: id,
              createdAt,
              deliveryChallenge: p.challenge,
              permissionSet,
            },
          });
          assertOwner();
          await save({
            ...state,
            authorization: {
              id,
              createdAt,
              expiresAt: createdAt + 10 * 60_000,
              status: 'preparing',
              secret,
              remoteId: `a.${id}`,
              resultVersion: null,
              connectionId: randomUUID(),
              error: null,
              cancelConfirmed: false,
            },
          });
        } else if (input.action === 'cancel') {
          const f = state.authorization;
          if (f && ['preparing', 'authorizing'].includes(f.status))
            await save({ ...state, authorization: { ...f, status: 'cancelled', error: null } });
        } else if (input.action === 'disconnect') {
          const c = state.current;
          if (!c || c.status === 'disconnected') return;
          const rotating = state.operations.some(
            (o) =>
              o.connectionId === c.id &&
              o.kind === 'refresh' &&
              ['planned', 'in_flight'].includes(o.status),
          );
          let extra: CredentialOperation[] = [];
          // Local access is revoked even if the system vault cannot be unlocked for remote cleanup.
          try {
            if (!github && c.credentials && !rotating)
              extra = [await planOperation(c, revokeCredential(await tokenFor(c)), 'revoke')];
          } catch {
            /* recorded below as unconfirmed */
          }
          await save({
            ...state,
            current: {
              ...c,
              generation: c.generation + 1,
              status: 'disconnected',
              credentials: null,
              remoteRevocation: rotating || extra.length ? 'pending' : 'unknown',
              error: null,
              updatedAt: now(),
            },
            grants: state.grants.map((g) => ({ ...g, allowed: false, version: g.version + 1 })),
            operations: [
              ...state.operations
                .filter(
                  (o) => activeOp(o.status) || (o.connectionId === c.id && o.status === 'unknown'),
                )
                .slice(-28),
              ...extra,
            ],
          });
          invalidateReads();
        } else if (input.action === 'grant') {
          const p = options.plugin(),
            c = state.current;
          if (!p || !p.active || !c || c.status !== 'connected')
            throw new ConnectionError('connection-grant-unavailable');
          if (
            input.allowed &&
            input.expectedConnectionId !== undefined &&
            (input.expectedConnectionId !== c.id || input.expectedGeneration !== c.generation)
          )
            throw new ConnectionError('connection-grant-unavailable');
          const version = Math.max(0, ...state.grants.map((g) => g.version)) + 1;
          await save({
            ...state,
            grants: [
              {
                installationId: p.installationId,
                digest: p.digest,
                connectionId: c.id,
                generation: c.generation,
                version,
                allowed: input.allowed,
                ...(p.permissionSet && p.permissionSet !== 'notion-read'
                  ? { permissionSet: p.permissionSet }
                  : {}),
              },
            ],
          });
          if (input.allowed) revokedInstallations.delete(p.installationId);
          invalidateReads();
        }
      });
      // Database intent is committed before the first outbound request or browser launch.
      await drive();
      if (input.action === 'authorize' && state.authorization?.status === 'preparing')
        await drive();
      if (input.action === 'authorize') {
        const f = state.authorization;
        if (f?.status === 'authorizing' && f.secret) {
          const secret = await flowSecret(f);
          assertOwner();
          if (secret.url) await host({ action: 'browse', registration, url: secret.url });
        }
      }
      return view();
    },
    async revokePlugin() {
      if (closed) return;
      for (const g of state?.grants ?? []) revokedInstallations.add(g.installationId);
      invalidateReads();
      await serial(async () => {
        if (state && state.grants.some((g) => g.allowed))
          await save({
            ...state,
            grants: state.grants.map((g) => ({ ...g, allowed: false, version: g.version + 1 })),
          });
      });
    },
    async bindRun(runId: string, sessionId: string) {
      await serial(async () => {
        const c = state.current,
          p = options.plugin(),
          g = pluginGrant();
        if (c?.status === 'connected' && p && g)
          await options.store.bindConnectionRun(
            {
              runId,
              sessionId,
              connectionId: c.id,
              generation: c.generation,
              grantVersion: g.version,
              installationId: p.installationId,
              digest: p.digest,
              ...(p.permissionSet && p.permissionSet !== 'notion-read'
                ? { permissionSet: p.permissionSet }
                : {}),
            },
            registration,
          );
      });
    },
    finishRun: (runId: string) => options.store.finishConnectionRun(runId, registration),
    capability(plugin: ConnectorPlugin, scope: ConnectionScope): PluginConnections {
      return createConnectionCapability({
        registration,
        scope,
        permissionSet: plugin.permissionSet,
        store: options.store,
        read: options.read.bind(options),
        ...(options.write ? { write: options.write.bind(options) } : {}),
        now,
        assertScope: () => assertScope(plugin, scope),
        refresh,
        accessToken: async (connection) => (await tokenFor(connection)).accessToken,
        accessSignal: () => reads.signal,
        hasActiveRefresh: (id) =>
          state.operations.some(
            (o) => o.connectionId === id && o.kind === 'refresh' && activeOp(o.status),
          ),
        hasUnsettledRefresh: (id) =>
          state.operations.some(
            (o) =>
              o.connectionId === id &&
              o.kind === 'refresh' &&
              (activeOp(o.status) || o.status === 'unknown'),
          ),
        markReauthorizationRequired: (connection, error) =>
          serial(async () => {
            const current = state.current;
            if (
              current?.id === connection.id &&
              current.generation === connection.generation &&
              current.credentialVersion === connection.credentialVersion
            ) {
              await save({
                ...state,
                current: { ...current, status: 'reauthorization_required', error },
              });
              invalidateReads();
            }
          }),
      });
    },
    async dispose() {
      closed = true;
      if (timer) clearTimeout(timer);
      invalidateReads();
      await driving;
      await queue;
    },
  };
}
