import { randomUUID } from 'node:crypto';
import { ConnectionError, type Registration } from '../../shared/contracts/connections.ts';
import type {
  ConnectionRecord,
  ConnectionToken,
  CredentialOperation,
} from '../ports/connection-store.ts';
import {
  createDeliveryProof,
  type GatewayReply,
  type GatewayTransactions,
} from './gateway-client.ts';
import type { GithubDeviceProvider } from './github-device.ts';

type CredentialSource = Pick<
  ConnectionRecord,
  'id' | 'generation' | 'credentialVersion' | 'credentials'
>;

export type OperationSecret = {
  verifier: string;
  request: Record<string, unknown>;
};

interface CredentialSnapshot {
  readonly current: Readonly<ConnectionRecord> | null;
  readonly operations: readonly CredentialOperation[];
}

interface CredentialChanges {
  current?: ConnectionRecord | null;
  operations?: CredentialOperation[];
  revokeGrants?: true;
  invalidateAccess?: true;
}

export function isActiveCredentialOperation(operation: CredentialOperation): boolean {
  return ['planned', 'in_flight', 'committed'].includes(operation.status);
}

export function hasCredentialRefresh(
  operations: readonly CredentialOperation[],
  connectionId: string,
  status: 'active' | 'unsettled',
): boolean {
  return operations.some(
    (op) =>
      op.connectionId === connectionId &&
      op.kind === 'refresh' &&
      (isActiveCredentialOperation(op) || (status === 'unsettled' && op.status === 'unknown')),
  );
}

export function createCredentialLifecycle(options: {
  registration: Registration;
  gateway: GatewayTransactions;
  github?: Pick<GithubDeviceProvider, 'refresh'>;
  now(): number;
  parseToken(raw: unknown): ConnectionToken;
  openToken(connection: ConnectionRecord): Promise<ConnectionToken>;
  sealRotatedToken(operation: CredentialOperation, token: ConnectionToken): Promise<string>;
  openOperation(operation: CredentialOperation): Promise<OperationSecret>;
  sealOperation(id: string, connection: CredentialSource, secret: OperationSecret): Promise<string>;
  currentIdentity(): ConnectionRecord['identity'];
  update(
    prepare: (
      state: CredentialSnapshot,
    ) => CredentialChanges | undefined | Promise<CredentialChanges | undefined>,
  ): Promise<void>;
}) {
  const { gateway } = options;
  const github = options.registration === 'github';
  const noRemoteRevoke =
    github || options.registration === 'dida365' || options.registration === 'baidu-netdisk';
  const revokeCredential = (token: ConnectionToken) =>
    options.registration === 'google'
      ? (token.refreshToken ?? token.accessToken)
      : token.accessToken;

  const planOperation = async (
    c: CredentialSource,
    token: string,
    kind: 'refresh' | 'revoke',
  ): Promise<CredentialOperation> => {
    const id = randomUUID(),
      createdAt = options.now(),
      p = createDeliveryProof();
    const secret = await options.sealOperation(id, c, {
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
        options.now() - o.createdAt > 10 * 60_000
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
  async function step(o: CredentialOperation) {
    if (!o.secret) return;
    if (github && o.status === 'in_flight') {
      await settleOperation(o, 'unknown');
      return;
    }
    const secret = await options.openOperation(o);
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
      await options.update(({ operations }) => ({
        operations: operations.map((p) =>
          p.id === o.id ? { ...p, status: 'completed', secret: null, source: null } : p,
        ),
      }));
      return;
    }
    await options.update(({ operations }) => {
      if (!operations.some((p) => p.id === o.id && p.status === 'planned')) return;
      return {
        operations: operations.map((p) => (p.id === o.id ? { ...p, status: 'in_flight' } : p)),
      };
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
          expiresAt: options.now() + 600000,
          resultVersion: randomUUID(),
          result: {
            ...(await options.github!.refresh(String(secret.request['token']))),
            identity: options.currentIdentity(),
          },
        }
      : await postResult(o, secret);
    if (reply.status === 'ready') {
      if (!reply.resultVersion) throw new ConnectionError('connection-gateway-invalid');
      if (o.kind === 'revoke' && (reply.result as { revoked?: unknown })?.revoked !== true)
        throw new ConnectionError('connection-gateway-invalid');
      const token = o.kind === 'refresh' ? options.parseToken(reply.result) : null;
      const cipher = token ? await options.sealRotatedToken(o, token) : null;
      const resultVersion = reply.resultVersion;
      await options.update(async ({ current: c, operations }) => {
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
              updatedAt: options.now(),
            };
          } else {
            // A late refresh after disconnect is cleanup material only, never a live connection.
            if (!noRemoteRevoke) {
              const source = {
                id: o.connectionId,
                generation: o.generation,
                credentialVersion: o.credentialVersion + 1,
                credentials: null,
              };
              extra = [await planOperation(source, revokeCredential(token), 'revoke')];
            }
          }
        } else if (c?.id === o.connectionId && c.status === 'disconnected')
          current = {
            ...c,
            remoteRevocation: operations.some(
              (p) => p.connectionId === c.id && p.kind === 'refresh' && p.status === 'unknown',
            )
              ? 'unknown'
              : 'confirmed',
          };
        return {
          current,
          operations: [
            ...operations.map((p) =>
              p.id === o.id
                ? {
                    ...p,
                    status: 'committed' as const,
                    resultVersion,
                    error: null,
                  }
                : p,
            ),
            ...extra,
          ],
        };
      });
    } else if (['failed', 'unknown', 'expired', 'acked', 'cancelled'].includes(reply.status)) {
      await settleOperation(
        o,
        reply.status === 'failed' && reply.certainty === 'rejected' ? 'failed' : 'unknown',
      );
    }
  }
  async function settleOperation(o: CredentialOperation, status: 'failed' | 'unknown') {
    await options.update(async ({ current: c, operations }) => {
      if (o.status === 'committed') {
        return {
          operations: operations.map((p) =>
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
        };
      }
      let extra: CredentialOperation[] = [];
      if (
        !noRemoteRevoke &&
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
          extra = [
            await planOperation(old, revokeCredential(await options.openToken(old)), 'revoke'),
          ];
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
      return {
        current,
        operations: [
          ...operations.map((p) =>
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
        invalidateAccess: true,
      };
    });
  }

  async function planRefresh() {
    await options.update(async ({ current: c, operations }) => {
      if (
        !c?.credentials ||
        c.status === 'disconnected' ||
        operations.some(
          (o) =>
            o.connectionId === c.id && (isActiveCredentialOperation(o) || o.status === 'unknown'),
        )
      )
        throw new ConnectionError('connection-refresh-unavailable');
      const token = await options.openToken(c);
      if (!token.refreshToken) throw new ConnectionError('connection-refresh-unavailable');
      const op = await planOperation(c, token.refreshToken, 'refresh');
      return { operations: [...operations.filter(isActiveCredentialOperation).slice(-28), op] };
    });
  }

  async function disconnect(assertOwner: () => void) {
    await options.update(async ({ current: c, operations }) => {
      assertOwner();
      if (!c || c.status === 'disconnected') return;
      const rotating = operations.some(
        (o) =>
          o.connectionId === c.id &&
          o.kind === 'refresh' &&
          ['planned', 'in_flight'].includes(o.status),
      );
      let extra: CredentialOperation[] = [];
      // Local access is revoked even if the system vault cannot be unlocked for remote cleanup.
      try {
        if (!noRemoteRevoke && c.credentials && !rotating)
          extra = [await planOperation(c, revokeCredential(await options.openToken(c)), 'revoke')];
      } catch {
        /* recorded below as unconfirmed */
      }
      return {
        current: {
          ...c,
          generation: c.generation + 1,
          status: 'disconnected',
          credentials: null,
          remoteRevocation: (!noRemoteRevoke && rotating) || extra.length ? 'pending' : 'unknown',
          error: null,
          updatedAt: options.now(),
        },
        revokeGrants: true,
        operations: [
          ...operations
            .filter(
              (o) =>
                isActiveCredentialOperation(o) ||
                (o.connectionId === c.id && o.status === 'unknown'),
            )
            .slice(-28),
          ...extra,
        ],
        invalidateAccess: true,
      };
    });
  }

  async function advance(operation: CredentialOperation) {
    try {
      await step(operation);
    } catch (error) {
      const code = error instanceof ConnectionError ? error.code : 'connection-operation-failed';
      if (
        github ||
        options.now() - operation.createdAt > 15 * 60_000 ||
        code === 'connection-identity-mismatch'
      ) {
        await settleOperation(operation, 'unknown');
      } else {
        await options.update(({ operations }) => ({
          operations: operations.map((p) => (p.id === operation.id ? { ...p, error: code } : p)),
        }));
      }
    }
  }

  return { planRefresh, disconnect, advance };
}
