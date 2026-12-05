import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import { groupConnectorByRegistration } from './providers/group-connector-tools.ts';
import type { TeamGroupPluginStore } from '../ports/team-group-plugin-store.ts';
import { randomUUID } from 'node:crypto';
import type {
  PluginConnections,
  ConnectionHttpRequest,
  ConnectionHttpResponse,
} from '@limea/plugin-api';
import type { GithubDeviceProvider } from './github-device.ts';
import { createConnectionRequests, type ConnectorPlugin } from './connection-requests.ts';
import {
  createConnectionCapability,
  type ConnectionScope,
  type ConnectionWriter,
} from './connection-capability.ts';
import {
  ConnectionError,
  NOTION_GATEWAY,
  type Registration,
  type ConnectionHostRequest,
  type ConnectionHostReply,
  type ConnectionAction,
  type ConnectionSecretBinding,
} from '../../shared/contracts/connections.ts';
import {
  connectionTokenSchema,
  type ConnectionStore,
  type ConnectionState,
  type ConnectionRecord,
} from '../ports/connection-store.ts';
import {
  activeAuthorizationStatuses,
  createConnectionAuthorization,
  type AuthorizationFlow,
  type AuthorizationSecret,
} from './connection-authorization.ts';
import {
  createDeliveryProof,
  createGatewayTransactions,
  type GatewayClient,
} from './gateway-client.ts';
import {
  createCredentialLifecycle,
  hasCredentialRefresh,
  isActiveCredentialOperation,
  type OperationSecret,
} from './credential-lifecycle.ts';

export type { ConnectorPlugin } from './connection-requests.ts';
export type { ConnectionScope } from './connection-capability.ts';
export type { NotionRead } from '../../shared/contracts/connections.ts';
const code = (e: unknown) =>
  e instanceof ConnectionError ? e.code : 'connection-operation-failed';
export function createConnectionService(options: {
  registration?: Registration;
  store: ConnectionStore & Partial<Pick<TeamGroupPluginStore, 'isTeamGroupPluginExecutionActive'>>;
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
  const todoist = registration === 'todoist';
  const dida365 = registration === 'dida365';
  const baiduNetdisk = registration === 'baidu-netdisk';
  const permissionSet = github
    ? 'github-repository'
    : google
      ? 'gmail-modify'
      : todoist
        ? 'todoist-read-write'
        : dida365
          ? 'dida365-read-write'
          : baiduNetdisk
            ? 'baidu-netdisk-read-write'
            : 'notion-read';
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
  const tokenFor = async (c: ConnectionRecord) =>
    parseToken(
      await open(binding(c.id, c.generation, c.credentialVersion, 'credentials'), c.credentials!),
    );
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
  function currentGrantIdentity() {
    const connection = state.current;
    const grant = pluginGrant();
    if (connection?.status !== 'connected' || !connection.credentials || !grant) return undefined;
    const { connectionId, generation, installationId, digest, version } = grant;
    return { connectionId, generation, installationId, digest, grantVersion: version };
  }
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
  const credentials = createCredentialLifecycle({
    registration,
    gateway,
    ...(options.github ? { github: options.github } : {}),
    now,
    parseToken,
    openToken: tokenFor,
    openOperation: (operation) =>
      open<OperationSecret>(
        binding(operation.id, operation.generation, operation.credentialVersion, 'operation'),
        operation.secret!,
      ),
    sealOperation: (id, source, value) =>
      seal(binding(id, source.generation, source.credentialVersion, 'operation'), value),
    sealRotatedToken: (operation, token) =>
      seal(
        binding(
          operation.connectionId,
          operation.generation,
          operation.credentialVersion + 1,
          'credentials',
        ),
        token,
      ),
    currentIdentity: () => state.current?.identity ?? {},
    update: (prepare) =>
      serial(async () => {
        const changes = await prepare({ current: state.current, operations: state.operations });
        if (!changes) return;
        await save({
          ...state,
          current: changes.current === undefined ? state.current : changes.current,
          operations: changes.operations ?? state.operations,
          grants: changes.revokeGrants
            ? state.grants.map((g) => ({ ...g, allowed: false, version: g.version + 1 }))
            : state.grants,
        });
        if (changes.invalidateAccess) invalidateReads();
      }),
  });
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
      for (const operation of state.operations.filter(isActiveCredentialOperation))
        await credentials.advance(operation);
    })()
      .catch(() => {})
      .finally(() => {
        driving = undefined;
        if (
          !closed &&
          (state.authorization?.secret || state.operations.some(isActiveCredentialOperation))
        )
          schedule();
      });
    return driving;
  }
  async function refresh() {
    await credentials.planRefresh();
    await drive();
    if (
      (google || github || todoist || baiduNetdisk) &&
      state.operations.some((op) => op.kind === 'refresh' && op.status === 'committed')
    )
      await drive();
  }
  async function assertScope(plugin: ConnectorPlugin, scope: ConnectionScope) {
    scope.signal.throwIfAborted();
    if (closed) throw new ConnectionError('connection-closed');
    const run = await options.store.getConnectionRun(scope.runId, registration);
    const running = await options.isRunActive(scope.runId, scope.sessionId);
    const groupSpec = groupConnectorByRegistration(registration);
    if (
      isTeamGroupSessionId(scope.sessionId) &&
      (!groupSpec ||
        plugin.permissionSet !== groupSpec.permissionSet ||
        !(await options.store.isTeamGroupPluginExecutionActive?.(scope.executionId, registration)))
    )
      throw new ConnectionError('connection-access-denied');
    scope.signal.throwIfAborted();
    const p = options.plugin(),
      c = state.current,
      grant = pluginGrant();
    if (
      !run ||
      scope.pluginAccessAllowed?.() === false ||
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
  async function beginAuthorization(assertOwner: () => void) {
    await serial(async () => {
      assertOwner();
      if (
        (state.current && state.current.status !== 'disconnected') ||
        (state.authorization && activeAuthorizationStatuses.includes(state.authorization.status))
      )
        throw new ConnectionError('connection-already-active');
      await host({ action: 'check' });
      const id = randomUUID(),
        createdAt = now(),
        p = createDeliveryProof();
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
    });
  }

  async function cancelAuthorization(assertOwner: () => void) {
    await serial(async () => {
      assertOwner();
      const f = state.authorization;
      if (f && ['preparing', 'authorizing'].includes(f.status))
        await save({ ...state, authorization: { ...f, status: 'cancelled', error: null } });
    });
  }

  async function browseAuthorization(assertOwner: () => void) {
    const flow = state.authorization;
    if (flow?.status !== 'authorizing' || !flow.secret) return;
    const secret = await flowSecret(flow);
    assertOwner();
    if (secret.url) await host({ action: 'browse', registration, url: secret.url });
  }

  async function updateGrant(
    input: Extract<ConnectionAction, { action: 'grant' }>,
    assertOwner: () => void,
  ) {
    await serial(async () => {
      assertOwner();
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
    });
  }

  const requests = createConnectionRequests({
    registration,
    store: options.store,
    now,
    getViewState: () => state,
    plugin: options.plugin.bind(options),
    isPluginAllowed: () => Boolean(pluginGrant()),
    actions: {
      authorize: async (assertOwner) => {
        await beginAuthorization(assertOwner);
        await drive();
        if (state.authorization?.status === 'preparing') await drive();
        await browseAuthorization(assertOwner);
      },
      resume: async (assertOwner) => {
        await drive();
        await browseAuthorization(assertOwner);
      },
      browse: (url) => host({ action: 'browse', registration, url }),
      cancel: cancelAuthorization,
      disconnect: credentials.disconnect,
      refresh,
      updateGrant,
      advance: drive,
    },
  });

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
    ...requests,
    currentGrantIdentity,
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
        const identity = currentGrantIdentity();
        if (!identity) return;
        const permissionSet = options.plugin()?.permissionSet;
        await options.store.bindConnectionRun(
          {
            runId,
            sessionId,
            ...identity,
            ...(permissionSet && permissionSet !== 'notion-read' ? { permissionSet } : {}),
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
        hasActiveRefresh: (id) => hasCredentialRefresh(state.operations, id, 'active'),
        hasUnsettledRefresh: (id) => hasCredentialRefresh(state.operations, id, 'unsettled'),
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
