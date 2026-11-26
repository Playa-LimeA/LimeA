import { randomUUID } from 'node:crypto';
import { ConnectionError, type Registration } from '../../shared/contracts/connections.ts';
import type { ConnectionState, ConnectionToken } from '../ports/connection-store.ts';
import type { GatewayReply, GatewayTransactions } from './gateway-client.ts';
import type { GithubDeviceCode, GithubDeviceProvider } from './github-device.ts';

export type AuthorizationFlow = NonNullable<ConnectionState['authorization']>;
export type AuthorizationUpdate = Partial<Omit<AuthorizationFlow, 'id'>>;
export type AuthorizationSecret = {
  verifier: string;
  request: Record<string, unknown>;
  url?: string;
  device?: GithubDeviceCode;
  nextPollAt?: number;
  polling?: boolean;
  token?: ConnectionToken;
};

export const activeAuthorizationStatuses: readonly AuthorizationFlow['status'][] = [
  'preparing',
  'authorizing',
  'persisted',
];

export function createConnectionAuthorization(options: {
  registration: Registration;
  gateway: GatewayTransactions;
  github?: GithubDeviceProvider;
  now(): number;
  parseToken(raw: unknown): ConnectionToken;
  openSecret(flow: AuthorizationFlow): Promise<AuthorizationSecret>;
  sealSecret(id: string, secret: AuthorizationSecret): Promise<string>;
  update(
    id: string,
    statuses: readonly AuthorizationFlow['status'][],
    changes: AuthorizationUpdate,
  ): Promise<boolean>;
  commit(flow: AuthorizationFlow, token: ConnectionToken, resultVersion: string): Promise<void>;
}) {
  async function advanceGithub(f: AuthorizationFlow, github: GithubDeviceProvider) {
    const secret = await options.openSecret(f);
    const update = async (
      next: Partial<NonNullable<ConnectionState['authorization']>>,
      value?: AuthorizationSecret,
    ) => {
      const ciphertext = value ? await options.sealSecret(f.id, value) : undefined;
      return options.update(f.id, [f.status], {
        ...next,
        ...(ciphertext ? { secret: ciphertext } : {}),
      });
    };
    if (f.status === 'cancelled') {
      await update({ secret: null, userCode: undefined, cancelConfirmed: true });
      return;
    }
    if (f.status !== 'preparing' && f.status !== 'authorizing') return;
    if (options.now() >= f.expiresAt) {
      await update({
        status: 'expired',
        secret: null,
        userCode: undefined,
        error: 'connection-authorization-expired',
      });
      return;
    }
    if (f.status === 'preparing') {
      const device = await github.start();
      await update(
        {
          status: 'authorizing',
          expiresAt: options.now() + device.expires_in * 1000,
          userCode: device.user_code,
          error: null,
        },
        {
          ...secret,
          device,
          url: device.verification_uri,
          nextPollAt: options.now() + device.interval * 1000,
        },
      );
      return;
    }
    if (secret.token) {
      const identified = await github.identify(options.parseToken(secret.token));
      await options.commit(f, identified, randomUUID());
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
    if (!secret.device || options.now() < (secret.nextPollAt ?? 0)) return;
    if (!(await update({}, { ...secret, polling: true }))) return;
    const result = await github.poll(secret.device.device_code);
    if (typeof result !== 'string') {
      // Persist the received credentials before the retryable profile request.
      if (await update({}, { ...secret, token: result, polling: false }))
        await options.commit(f, await github.identify(result), randomUUID());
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
          nextPollAt: options.now() + interval * 1000,
        },
      );
    }
  }

  async function advanceGateway(f: AuthorizationFlow) {
    if (
      !activeAuthorizationStatuses.includes(f.status) &&
      !(f.status === 'cancelled' && !f.cancelConfirmed)
    )
      return;
    const { gateway } = options;
    const secret = await options.openSecret(f);
    const id = 'a.' + f.id;
    const base = `${gateway.resultPath}/authorizations/${id}`;
    const delivery = { deliveryVerifier: secret.verifier };
    if (f.status === 'cancelled') {
      const reply = await gateway.post(base + '/cancel', delivery, id, 'authorization');
      await options.update(f.id, ['cancelled'], {
        cancelConfirmed: true,
        secret: null,
        error: reply.cleanup === 'unconfirmed' ? 'connection-cleanup-unknown' : null,
      });
      return;
    }
    if (f.status === 'persisted') {
      const ack = await gateway.post(
        base + '/ack',
        { ...delivery, resultVersion: f.resultVersion },
        id,
        'authorization',
      );
      if (ack.status !== 'acked') throw new ConnectionError('connection-ack-unconfirmed');
      await options.update(f.id, ['persisted'], { status: 'completed', secret: null, error: null });
      return;
    }
    const result = () => gateway.post(base + '/result', delivery, id, 'authorization');
    let reply: GatewayReply =
      f.status === 'preparing'
        ? await gateway.post(
            gateway.creationPath + '/authorizations',
            secret.request,
            id,
            'authorization',
          )
        : await result();
    if (reply.status === 'ready' && reply.result === undefined) reply = await result();
    if (reply.status === 'ready') {
      const token = options.parseToken(reply.result);
      if (
        !reply.resultVersion ||
        (options.registration === 'google' && !token.identity.emailAddress) ||
        (options.registration === 'baidu-netdisk' && !token.identity.userId)
      )
        throw new ConnectionError('connection-gateway-invalid');
      await options.commit(f, token, reply.resultVersion);
      // A flow cancelled during exchange is cleaned up on the next tick.
    } else if (['failed', 'unknown', 'expired', 'cancelled', 'acked'].includes(reply.status)) {
      await options.update(f.id, activeAuthorizationStatuses, {
        status:
          reply.status === 'expired'
            ? 'expired'
            : reply.status === 'unknown' || reply.status === 'acked'
              ? 'unknown'
              : 'failed',
        secret: null,
        error: `connection-authorization-${reply.status}`,
      });
    } else if (reply.authorizationUrl) {
      const ciphertext = await options.sealSecret(f.id, { ...secret, url: reply.authorizationUrl });
      await options.update(f.id, ['preparing'], {
        status: 'authorizing',
        secret: ciphertext,
        expiresAt: reply.expiresAt,
        error: null,
      });
    }
  }

  return {
    async advance(flow: ConnectionState['authorization']) {
      if (!flow?.secret) return;
      if (options.registration === 'github') {
        if (options.github) await advanceGithub(flow, options.github);
      } else {
        await advanceGateway(flow);
      }
    },
  };
}
