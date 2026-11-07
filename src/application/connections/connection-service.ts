import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type {
  PluginConnections,
  ConnectionHttpRequest,
  ConnectionHttpResponse,
} from '@limea/plugin-api';
import {
  canonicalGmailWrite,
  checkGmailRead,
  gmailOrigin,
} from '../../infrastructure/connections/gmail-operations.ts';
import {
  canonicalGithubWrite,
  checkGithubRead,
  githubOrigin,
} from '../../infrastructure/connections/github-operations.ts';
import type { GithubDeviceProvider, GithubDeviceCode } from './github-device.ts';
import { checkCredentialRequest } from './credential-request.ts';
import { canonicalNotionWrite } from './credential-write.ts';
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
import type { GatewayClient, GatewayReply } from './gateway-client.ts';

export interface ConnectorPlugin {
  installationId: string;
  digest: string;
  active: boolean;
  name: string;
  permissionSet?: 'notion-read' | 'notion-read-write' | 'gmail-modify' | 'github-repository';
}
export interface ConnectionScope {
  runId: string;
  sessionId: string;
  executionId: string;
  signal: AbortSignal;
}
export type { NotionRead } from '../../shared/contracts/connections.ts';
type Secret = {
  verifier: string;
  request: Record<string, unknown>;
  url?: string;
  device?: GithubDeviceCode;
  nextPollAt?: number;
  polling?: boolean;
  token?: ReturnType<typeof connectionTokenSchema.parse>;
};
const activeAuth = (s: string) => ['preparing', 'authorizing', 'persisted'].includes(s);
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
  write?(
    input: ReturnType<typeof canonicalNotionWrite> | ReturnType<typeof canonicalGithubWrite>,
    token: string,
    signal: AbortSignal,
  ): Promise<ConnectionHttpResponse>;
  now?: () => number;
  pollMs?: number;
}) {
  const registration = options.registration ?? 'notion';
  const google = registration === 'google';
  const github = registration === 'github';
  const permissionSet = github ? 'github-repository' : google ? 'gmail-modify' : 'notion-read';
  const creationPath = '/v1/registrations/' + registration;
  const resultPath = google || github ? creationPath : '/v1';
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
  const flowSecret = (f: NonNullable<ConnectionState['authorization']>) =>
    open<Secret>(binding(f.id, 0, 0, 'authorization'), f.secret!);
  const opSecret = (o: CredentialOperation) =>
    open<Secret>(binding(o.id, o.generation, o.credentialVersion, 'operation'), o.secret!);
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
  const checked = (reply: GatewayReply, id: string, kind: GatewayReply['kind']) => {
    if (reply.id !== id || reply.kind !== kind || reply.registrationId !== registration)
      throw new ConnectionError('connection-gateway-invalid');
    return reply;
  };
  const postResult = async (o: CredentialOperation, secret: Secret) => {
    // Missing records may be created only with the original persisted request, inside its freshness window.
    try {
      return checked(
        await options.gateway.post(`${resultPath}/token-operations/${o.remoteId}/result`, {
          deliveryVerifier: secret.verifier,
        }),
        o.remoteId,
        o.kind,
      );
    } catch (e) {
      if (
        !(e instanceof ConnectionError) ||
        e.code !== 'connection-record-unavailable' ||
        now() - o.createdAt > 10 * 60_000
      )
        throw e;
      const created = checked(
        await options.gateway.post(creationPath + '/token-operations', secret.request),
        o.remoteId,
        o.kind,
      );
      return created.status === 'ready'
        ? checked(
            await options.gateway.post(`${resultPath}/token-operations/${o.remoteId}/result`, {
              deliveryVerifier: secret.verifier,
            }),
            o.remoteId,
            o.kind,
          )
        : created;
    }
  };
  async function commitAuthorization(
    f: NonNullable<ConnectionState['authorization']>,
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
  async function driveGithubAuthorization() {
    const f = state.authorization;
    if (!f?.secret || !options.github) return;
    const secret = await flowSecret(f);
    const update = async (
      next: Partial<NonNullable<ConnectionState['authorization']>>,
      value?: Secret,
    ) => {
      const ciphertext = value
        ? await seal(binding(f.id, 0, 0, 'authorization'), value)
        : undefined;
      return serial(async () => {
        if (state.authorization?.id !== f.id || state.authorization.status !== f.status)
          return false;
        await save({
          ...state,
          authorization: {
            ...state.authorization,
            ...next,
            ...(ciphertext ? { secret: ciphertext } : {}),
          },
        });
        return true;
      });
    };
    if (f.status === 'cancelled') {
      await update({ secret: null, userCode: undefined, cancelConfirmed: true });
      return;
    }
    if (!['preparing', 'authorizing'].includes(f.status)) return;
    if (now() >= f.expiresAt) {
      await update({
        status: 'expired',
        secret: null,
        userCode: undefined,
        error: 'connection-authorization-expired',
      });
      return;
    }
    if (f.status === 'preparing') {
      const device = await options.github.start();
      await update(
        {
          status: 'authorizing',
          expiresAt: now() + device.expires_in * 1000,
          userCode: device.user_code,
          error: null,
        },
        {
          ...secret,
          device,
          url: device.verification_uri,
          nextPollAt: now() + device.interval * 1000,
        },
      );
      return;
    }
    if (secret.token) {
      const identified = await options.github.identify(parseToken(secret.token));
      await commitAuthorization(f, identified, randomUUID());
      return;
    }
    // A process interruption after a poll may have consumed the one-use device code.
    if (secret.polling) {
      await update({
        status: 'unknown',
        secret: null,
        userCode: undefined,
        error: 'connection-device-outcome-unknown',
      });
      return;
    }
    if (!secret.device || now() < (secret.nextPollAt ?? 0)) return;
    if (!(await update({}, { ...secret, polling: true }))) return;
    const result = await options.github.poll(secret.device.device_code);
    if (typeof result !== 'string') {
      // Persist the received credentials before the retryable profile request.
      if (await update({}, { ...secret, token: result, polling: false }))
        await commitAuthorization(f, await options.github.identify(result), randomUUID());
    } else if (result === 'expired' || result === 'denied') {
      await update({
        status: result === 'expired' ? 'expired' : 'failed',
        secret: null,
        userCode: undefined,
        error: 'connection-authorization-' + result,
      });
    } else {
      const interval = Math.min(300, secret.device.interval + (result === 'slow_down' ? 5 : 0));
      await update(
        { error: null },
        {
          ...secret,
          polling: false,
          device: { ...secret.device, interval },
          nextPollAt: now() + interval * 1000,
        },
      );
    }
  }
  async function driveAuthorization() {
    if (github) return driveGithubAuthorization();
    const f = state.authorization;
    if (!f?.secret || (!activeAuth(f.status) && !(f.status === 'cancelled' && !f.cancelConfirmed)))
      return;
    const secret = await flowSecret(f),
      base = `${resultPath}/authorizations/a.${f.id}`;
    if (f.status === 'cancelled') {
      const reply = checked(
        await options.gateway.post(`${base}/cancel`, { deliveryVerifier: secret.verifier }),
        `a.${f.id}`,
        'authorization',
      );
      await serial(async () => {
        if (state.authorization?.id === f.id && state.authorization.status === 'cancelled')
          await save({
            ...state,
            authorization: {
              ...state.authorization,
              cancelConfirmed: true,
              secret: null,
              error: reply.cleanup === 'unconfirmed' ? 'connection-cleanup-unknown' : null,
            },
          });
      });
      return;
    }
    if (f.status === 'persisted') {
      const ack = checked(
        await options.gateway.post(`${base}/ack`, {
          deliveryVerifier: secret.verifier,
          resultVersion: f.resultVersion,
        }),
        `a.${f.id}`,
        'authorization',
      );
      if (ack.status !== 'acked') throw new ConnectionError('connection-ack-unconfirmed');
      await serial(async () => {
        if (state.authorization?.id === f.id && state.authorization.status === 'persisted')
          await save({
            ...state,
            authorization: {
              ...state.authorization,
              status: 'completed',
              secret: null,
              error: null,
            },
          });
      });
      return;
    }
    let reply: GatewayReply;
    if (f.status === 'preparing')
      reply = checked(
        await options.gateway.post(creationPath + '/authorizations', secret.request),
        `a.${f.id}`,
        'authorization',
      );
    else
      reply = checked(
        await options.gateway.post(`${base}/result`, { deliveryVerifier: secret.verifier }),
        `a.${f.id}`,
        'authorization',
      );
    if (reply.status === 'ready' && reply.result === undefined)
      reply = checked(
        await options.gateway.post(`${base}/result`, { deliveryVerifier: secret.verifier }),
        `a.${f.id}`,
        'authorization',
      );
    if (reply.status === 'ready') {
      const token = parseToken(reply.result);
      if (!reply.resultVersion || (google && !token.identity.emailAddress))
        throw new ConnectionError('connection-gateway-invalid');
      await commitAuthorization(f, token, reply.resultVersion!);
      // Cancellation may have won the local CAS; the cancelled flow will clean up remotely next tick.
    } else if (['failed', 'unknown', 'expired', 'cancelled', 'acked'].includes(reply.status)) {
      await serial(async () => {
        if (state.authorization?.id === f.id && activeAuth(state.authorization.status))
          await save({
            ...state,
            authorization: {
              ...state.authorization,
              status:
                reply.status === 'expired'
                  ? 'expired'
                  : reply.status === 'unknown' || reply.status === 'acked'
                    ? 'unknown'
                    : 'failed',
              secret: null,
              error: `connection-authorization-${reply.status}`,
            },
          });
      });
    } else if (reply.authorizationUrl) {
      const secretCipher = await seal(binding(f.id, 0, 0, 'authorization'), {
        ...secret,
        url: reply.authorizationUrl,
      });
      await serial(async () => {
        if (state.authorization?.id === f.id && state.authorization.status === 'preparing')
          await save({
            ...state,
            authorization: {
              ...state.authorization,
              status: 'authorizing',
              secret: secretCipher,
              expiresAt: reply.expiresAt,
              error: null,
            },
          });
      });
    }
  }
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
        : checked(
            await options.gateway.post(`${resultPath}/token-operations/${o.remoteId}/ack`, {
              deliveryVerifier: secret.verifier,
              resultVersion: o.resultVersion,
            }),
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
        await driveAuthorization();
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
            (state.authorization && activeAuth(state.authorization.status))
          )
            throw new ConnectionError('connection-already-active');
          await host({ action: 'check' });
          const id = randomUUID(),
            createdAt = now(),
            p = proof();
          const secret = await seal(binding(id, 0, 0, 'authorization'), {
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
      let calls = 0;
      const read = async (input: ConnectionHttpRequest): Promise<ConnectionHttpResponse> => {
        const url = new URL(input.url);
        if (input.provider !== registration) throw new ConnectionError('connection-access-denied');
        const isRead =
          input.method === 'GET' ||
          (input.method === 'POST' &&
            (url.pathname === '/v1/search' ||
              /^\/v1\/data_sources\/[a-f0-9-]+\/query$/i.test(url.pathname)));
        if (!isRead) {
          if (
            !options.write ||
            plugin.permissionSet !==
              (github ? 'github-repository' : google ? 'gmail-modify' : 'notion-read-write') ||
            url.origin !==
              (github ? githubOrigin : google ? gmailOrigin : 'https://api.notion.com') ||
            url.username ||
            url.password ||
            url.hash ||
            url.search ||
            Object.keys(input.headers ?? {}).some(
              (key) =>
                !(
                  google || github ? ['content-type'] : ['content-type', 'notion-version']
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
            github ? canonicalGithubWrite : google ? canonicalGmailWrite : canonicalNotionWrite
          )({
            method: input.method,
            path: url.pathname,
            ...(body === undefined ? {} : { body }),
          });
          if (++calls > 16) throw new ConnectionError('connection-read-budget');
          let c = await assertScope(plugin, scope);
          if (
            (google || github) &&
            c.expiryKnowledge === 'known' &&
            c.expiresAt !== null &&
            c.expiresAt <= now() + 60_000
          ) {
            await refresh();
            c = await assertScope(plugin, scope);
          }
          if (
            (c.expiryKnowledge === 'known' &&
              c.expiresAt !== null &&
              c.expiresAt <= now() + 60_000) ||
            state.operations.some(
              (o) =>
                o.connectionId === c.id &&
                o.kind === 'refresh' &&
                (activeOp(o.status) || o.status === 'unknown'),
            )
          )
            throw new ConnectionError('connection-refresh-pending');
          const token = await tokenFor(c);
          const signal = AbortSignal.any([scope.signal, reads.signal]);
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
              createdAt: now(),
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
            const beforeDispatch = await assertScope(plugin, scope);
            if (
              beforeDispatch.credentialVersion !== c.credentialVersion ||
              (beforeDispatch.expiryKnowledge === 'known' &&
                beforeDispatch.expiresAt !== null &&
                beforeDispatch.expiresAt <= now() + 60_000) ||
              state.operations.some(
                (o) =>
                  o.connectionId === c.id &&
                  o.kind === 'refresh' &&
                  (activeOp(o.status) || o.status === 'unknown'),
              )
            )
              throw new ConnectionError('connection-refresh-pending');
            dispatched = true;
            const result = await options.write(operation, token.accessToken, signal);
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
              ((!dispatched && error.code === 'connection-refresh-pending') ||
                (dispatched &&
                  [
                    'connection-invalid-write',
                    ...(google || github ? ['connection-write-rejected'] : []),
                    'connection-reauthorization-required',
                    'connection-capability-denied',
                    'connection-object-unavailable',
                    'connection-rate-limited',
                  ].includes(error.code)));
            try {
              await options.store.finishConnectionWrite({
                executionId: scope.executionId,
                status: rejected ? 'failed' : 'unknown',
                code: rejected ? error.code : 'connection-write-unknown',
              });
            } catch {
              if (dispatched) throw new ConnectionError('connection-write-unknown');
              throw error;
            }
            if (rejected && error.code === 'connection-reauthorization-required')
              await serial(async () => {
                if (
                  state.current?.id === c.id &&
                  state.current.generation === c.generation &&
                  state.current.credentialVersion === c.credentialVersion
                ) {
                  await save({
                    ...state,
                    current: {
                      ...state.current,
                      status: 'reauthorization_required',
                      error: error.code,
                    },
                  });
                  invalidateReads();
                }
              });
            if (rejected) throw error;
            if (dispatched) throw new ConnectionError('connection-write-unknown');
            throw error;
          }
        }
        const kind = github
          ? checkGithubRead(input)
          : google
            ? checkGmailRead(input)
            : checkCredentialRequest(input);
        if (++calls > 16) throw new ConnectionError('connection-read-budget');
        const accessSignal = reads.signal;
        let c = await assertScope(plugin, scope);
        if (
          c.expiryKnowledge === 'known' &&
          c.expiresAt !== null &&
          c.expiresAt <= now() + 60_000
        ) {
          await refresh();
          c = await assertScope(plugin, scope);
        }
        if (
          state.operations.some(
            (o) => o.connectionId === c.id && o.kind === 'refresh' && activeOp(o.status),
          )
        )
          throw new ConnectionError('connection-refresh-pending');
        const token = await tokenFor(c),
          version = c.credentialVersion;
        const signal = AbortSignal.any([scope.signal, accessSignal]);
        const readId = randomUUID();
        await options.store.beginConnectionRead({
          registration,
          id: readId,
          runId: scope.runId,
          sessionId: scope.sessionId,
          executionId: scope.executionId,
          connectionId: c.id,
          generation: c.generation,
          operation: kind,
          createdAt: now(),
        });
        try {
          signal.throwIfAborted();
          const result = await options.read(input, token.accessToken, signal);
          signal.throwIfAborted();
          const after = await assertScope(plugin, scope);
          if (after.credentialVersion !== version)
            throw new ConnectionError('connection-access-denied');
          await options.store.finishConnectionRead({ id: readId, status: 'completed', code: null });
          signal.throwIfAborted();
          if ((await assertScope(plugin, scope)).credentialVersion !== version)
            throw new ConnectionError('connection-access-denied');
          signal.throwIfAborted();
          return result;
        } catch (e) {
          await options.store.finishConnectionRead({ id: readId, status: 'failed', code: code(e) });
          if (e instanceof ConnectionError && e.code === 'connection-reauthorization-required')
            await serial(async () => {
              if (
                state.current?.id === c.id &&
                state.current.generation === c.generation &&
                state.current.credentialVersion === version
              ) {
                await save({
                  ...state,
                  current: { ...state.current, status: 'reauthorization_required', error: e.code },
                });
                invalidateReads();
              }
            });
          throw e;
        }
      };
      return { request: read };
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
