import { DurableObject } from 'cloudflare:workers';
import { settings, configStamp, requireDispatch, type Settings } from './configuration.ts';
import { digest, equalHash, fingerprint, randomSecret, seal, unseal } from './crypto.ts';
import { json } from './http.ts';
import { googleAuthorizationUrl, performGoogle } from './google.ts';
import { authorizationUrl, performNotion } from './notion.ts';
import { todoistAuthorizationUrl, performTodoist } from './todoist.ts';
import { dida365AuthorizationUrl, performDida365 } from './dida365.ts';
import { baiduNetdiskAuthorizationUrl, performBaiduNetdisk } from './baidu-netdisk.ts';
import {
  AUTH_TTL,
  RESULT_TTL,
  INFLIGHT_TTL,
  TOMBSTONE_TTL,
  RelayError,
  fresh,
  summary,
  type AuthorizationInput,
  type TokenOperationInput,
  type Transaction,
  type OperationResult,
} from './protocol.ts';

export type Command =
  | { action: 'authorize'; input: AuthorizationInput }
  | { action: 'token'; input: TokenOperationInput }
  | { action: 'callback'; state: string; code?: string; denied: boolean }
  | { action: 'result' | 'cancel' | 'ack'; verifier: string; resultVersion?: string };

function context(record: Transaction, purpose: string) {
  return JSON.stringify([1, record.gatewayId, record.registrationId, record.id, purpose]);
}
function terminal(
  record: Transaction,
  status: Transaction['status'],
  certainty: Transaction['certainty'],
  error?: string,
): Transaction {
  return { ...record, status, certainty, error, material: undefined };
}
function expire(record: Transaction | undefined, now: number): Transaction | undefined {
  if (!record || record.purgeAt <= now) return undefined;
  if (record.expiresAt > now) return record;
  if (record.status === 'pending')
    return terminal(record, 'expired', 'not_sent', 'authorization_expired');
  if (record.status === 'exchanging')
    return terminal(record, 'unknown', 'unknown', 'upstream_outcome_unknown');
  if (record.status === 'ready') return terminal(record, 'expired', 'confirmed', 'result_expired');
  return record;
}

export class OAuthTransaction extends DurableObject<Env> {
  // The platform transaction persists the state transition and its cleanup alarm together.
  // Only local storage is accessed here; provider calls always happen after commit.
  private async change<T>(
    operation: (record: Transaction | undefined) => { record: Transaction | undefined; value: T },
    forceAlarm = false,
  ): Promise<T> {
    return this.ctx.storage.transaction(async (storage) => {
      const original = await storage.get<Transaction>('record');
      if (original && original.schemaVersion !== 1)
        throw new RelayError('unsupported_stored_version', 503, 'unknown');
      const { record, value } = operation(expire(original, Date.now()));
      if (JSON.stringify(record) !== JSON.stringify(original) || forceAlarm) {
        if (record) {
          await storage.put('record', record);
          const active = ['pending', 'exchanging', 'ready'].includes(record.status);
          await storage.setAlarm(
            active ? Math.min(record.expiresAt, record.purgeAt) : record.purgeAt,
          );
        } else {
          await storage.delete('record');
          await storage.deleteAlarm();
        }
      }
      return value;
    });
  }
  private snapshot() {
    return this.change((record) => ({ record, value: record }));
  }

  async alarm() {
    try {
      await this.change((record) => ({ record, value: undefined }), true);
    } catch {
      console.error(JSON.stringify({ event: 'cleanup_failed' }));
      throw new Error('cleanup_failed'); // Platform alarm retry; never replay provider calls.
    }
  }

  async handle(command: Command, registration?: string): Promise<Response> {
    try {
      const config = settings(this.env, registration);
      if (command.action === 'authorize') return json(await this.create(command.input, config));
      if (command.action === 'token') return json(await this.create(command.input, config));
      if (command.action === 'callback') return json(await this.callback(command, config));
      return json(await this.access(command, config));
    } catch (error) {
      if (error instanceof RelayError)
        return json({ error: error.code, certainty: error.certainty }, error.status);
      console.error(JSON.stringify({ event: 'transaction_failed' }));
      // A caller cannot infer that an upstream operation was not dispatched from a 500.
      return json({ error: 'internal_error', certainty: 'unknown' }, 500);
    }
  }

  private async create(input: AuthorizationInput | TokenOperationInput, config: Settings) {
    const kind = 'operation' in input ? input.operation : 'authorization';
    if (
      (kind !== 'authorization' && config.REGISTRATION_ID === 'dida365') ||
      (kind === 'revoke' && config.REGISTRATION_ID === 'baidu-netdisk')
    )
      throw new RelayError('invalid_operation', 400, 'not_sent');
    const stamp = await configStamp(config);
    const requestFingerprint = await fingerprint(config.FINGERPRINT_KEY, [stamp, input]);
    // Existing requests remain recoverable even when dispatch is disabled.
    let existing = await this.snapshot();
    if (existing) return this.created(existing, requestFingerprint, config);
    requireDispatch(config);
    fresh(input.createdAt);
    if (input.createdAt < Number(config.ACCEPT_CREATED_AFTER))
      throw new RelayError('stale_request');
    const now = Date.now();
    const id = `${kind === 'authorization' ? 'a' : 't'}.${input.requestId}`;
    const record: Transaction = {
      schemaVersion: 1,
      id,
      kind,
      registrationId: config.REGISTRATION_ID,
      gatewayId: config.GATEWAY_ID,
      configStamp: stamp,
      registrationVersion: config.CONFIG_VERSION,
      fingerprint: requestFingerprint,
      deliveryChallenge: input.deliveryChallenge,
      createdAt: now,
      purgeAt: now + TOMBSTONE_TTL,
      expiresAt: now + (kind === 'authorization' ? AUTH_TTL : INFLIGHT_TTL),
      status: kind === 'authorization' ? 'pending' : 'exchanging',
      certainty: kind === 'authorization' ? 'not_sent' : 'unknown',
    };
    if (kind === 'authorization') {
      const state = `${id}.${randomSecret()}`;
      record.stateHash = await digest(state);
      record.material = await seal(
        config.RESULT_KEYRING,
        config.REGISTRATION_ID === 'google'
          ? await googleAuthorizationUrl(config, state)
          : config.REGISTRATION_ID === 'todoist'
            ? todoistAuthorizationUrl(config, state)
            : config.REGISTRATION_ID === 'dida365'
              ? dida365AuthorizationUrl(config, state)
              : config.REGISTRATION_ID === 'baidu-netdisk'
                ? baiduNetdiskAuthorizationUrl(config, state)
                : authorizationUrl(config, state),
        context(record, 'authorization-url'),
      );
    } else {
      record.dispatchedAt = now;
    }
    const inserted = await this.change((current) => {
      if (current) return { record: current, value: false };
      fresh(input.createdAt);
      return { record, value: true };
    });
    if (!inserted) {
      existing = await this.snapshot();
      if (!existing) throw new RelayError('transaction_expired', 410);
      return this.created(existing, requestFingerprint, config);
    }
    if ('token' in input) await this.execute(config, record, input.token);
    const current = await this.snapshot();
    if (!current) throw new RelayError('transaction_expired', 410);
    return this.created(current, requestFingerprint, config);
  }

  private async created(record: Transaction, expectedFingerprint: string, config: Settings) {
    if (!(await equalHash(record.fingerprint, expectedFingerprint)))
      throw new RelayError('request_conflict', 409);
    let url: string | undefined;
    if (record.status === 'pending' && record.material) {
      url = await unseal<string>(
        config.RESULT_KEYRING,
        record.material,
        context(record, 'authorization-url'),
      );
    }
    const latest = await this.snapshot();
    if (!latest) throw new RelayError('transaction_expired', 410);
    return { ...summary(latest), authorizationUrl: latest.status === 'pending' ? url : undefined };
  }

  private async callback(command: Extract<Command, { action: 'callback' }>, config: Settings) {
    requireDispatch(config);
    const stamp = await configStamp(config);
    const stateHash = await digest(command.state);
    const previous = await this.snapshot();
    if (!previous?.stateHash || !(await equalHash(previous.stateHash, stateHash)))
      throw new RelayError('invalid_callback');
    const claimed = await this.change((record) => {
      if (!record || record.kind !== 'authorization' || record.status !== 'pending')
        throw new RelayError('callback_already_processed', 409);
      if (record.configStamp !== stamp) throw new RelayError('registration_changed', 409);
      if (command.denied) {
        const failed = terminal(record, 'failed', 'not_sent', 'authorization_denied');
        return { record: failed, value: failed };
      }
      const next = {
        ...terminal(record, 'exchanging', 'unknown'),
        dispatchedAt: Date.now(),
        expiresAt: Date.now() + INFLIGHT_TTL,
      };
      return { record: next, value: next };
    });
    if (!command.denied && command.code)
      await this.execute(config, claimed, command.code, command.state);
    return summary((await this.snapshot()) ?? claimed);
  }

  private async execute(config: Settings, record: Transaction, credential: string, state?: string) {
    let result: OperationResult;
    try {
      result =
        config.REGISTRATION_ID === 'google'
          ? await performGoogle(config, record.kind, credential, state)
          : config.REGISTRATION_ID === 'todoist'
            ? await performTodoist(config, record.kind, credential)
            : config.REGISTRATION_ID === 'dida365'
              ? await performDida365(config, record.kind, credential)
              : config.REGISTRATION_ID === 'baidu-netdisk'
                ? await performBaiduNetdisk(config, record.kind, credential)
                : await performNotion(config, record.kind, credential);
    } catch (error) {
      const failure =
        error instanceof RelayError
          ? error
          : new RelayError('upstream_outcome_unknown', 502, 'unknown');
      await this.change((current) => ({
        record:
          current?.status === 'exchanging'
            ? terminal(
                current,
                failure.certainty === 'rejected' ? 'failed' : 'unknown',
                failure.certainty,
                failure.code,
              )
            : current,
        value: undefined,
      }));
      return;
    }
    const version = crypto.randomUUID();
    const encrypted = await seal(
      config.RESULT_KEYRING,
      result,
      context(record, `result:${version}`),
    );
    const saved = await this.change((current) => {
      if (!current || current.status !== 'exchanging') return { record: current, value: false };
      const next: Transaction = {
        ...current,
        status: 'ready',
        certainty: 'confirmed',
        material: encrypted,
        resultVersion: version,
        expiresAt: Math.min(
          Date.now() + RESULT_TTL,
          current.kind === 'authorization'
            ? current.createdAt + AUTH_TTL + RESULT_TTL
            : current.purgeAt,
        ),
      };
      return { record: next, value: true };
    });
    if (!saved && 'accessToken' in result) await this.cleanup(config, result.accessToken);
  }

  private async cleanup(config: Settings, accessToken: string) {
    // Record intent before revocation. Neither alarms nor restarts repeat cleanup.
    await this.change((record) => ({
      record: record && { ...record, cleanup: 'unconfirmed' },
      value: undefined,
    }));
    if (config.REGISTRATION_ID === 'dida365' || config.REGISTRATION_ID === 'baidu-netdisk') return;
    try {
      if (config.REGISTRATION_ID === 'google') await performGoogle(config, 'revoke', accessToken);
      else if (config.REGISTRATION_ID === 'todoist')
        await performTodoist(config, 'revoke', accessToken);
      else await performNotion(config, 'revoke', accessToken);
      await this.change((record) => ({
        record: record && { ...record, cleanup: 'confirmed' },
        value: undefined,
      }));
    } catch {
      /* The durable unconfirmed status is the recovery evidence. */
    }
  }

  private async access(
    command: Extract<Command, { action: 'result' | 'cancel' | 'ack' }>,
    config: Settings,
  ) {
    const hash = await digest(command.verifier);
    const previous = await this.snapshot();
    if (!previous || !(await equalHash(previous.deliveryChallenge, hash)))
      throw new RelayError('invalid_delivery_proof', 403);
    if (command.action === 'ack') {
      return this.change((record) => {
        if (!record) throw new RelayError('transaction_expired', 410);
        if (
          !command.resultVersion ||
          command.resultVersion !== record.resultVersion ||
          !['ready', 'acked'].includes(record.status)
        )
          throw new RelayError('result_version_conflict', 409);
        const acked = terminal(record, 'acked', 'confirmed');
        return { record: acked, value: summary(acked) };
      });
    }
    if (command.action === 'cancel') {
      const cancelled = await this.change<{ before?: Transaction; after: Transaction }>(
        (record) => {
          if (!record) throw new RelayError('transaction_expired', 410);
          if (record.kind !== 'authorization') throw new RelayError('invalid_operation');
          if (['acked', 'cancelled', 'expired', 'failed', 'unknown'].includes(record.status))
            return { record, value: { before: undefined, after: record } };
          const next = terminal(record, 'cancelled', record.certainty);
          if (record.status !== 'pending') next.cleanup = 'unconfirmed';
          return { record: next, value: { before: record, after: next } };
        },
      );
      if (cancelled.before?.status === 'ready' && cancelled.before.material) {
        const token = await unseal<OperationResult>(
          config.RESULT_KEYRING,
          cancelled.before.material,
          context(cancelled.before, `result:${cancelled.before.resultVersion}`),
        );
        if ('accessToken' in token) await this.cleanup(config, token.accessToken);
      }
      return summary((await this.snapshot()) ?? cancelled.after);
    }
    let result: OperationResult | undefined;
    if (previous.status === 'ready' && previous.material) {
      result = await unseal<OperationResult>(
        config.RESULT_KEYRING,
        previous.material,
        context(previous, `result:${previous.resultVersion}`),
      );
    }
    const current = await this.snapshot();
    if (!current) throw new RelayError('transaction_expired', 410);
    return {
      ...summary(current),
      result:
        current.status === 'ready' && current.resultVersion === previous.resultVersion
          ? result
          : undefined,
    };
  }
}
