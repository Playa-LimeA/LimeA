import { lookup as dnsLookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import { Agent } from 'undici';
import { FileReadError } from '../../harness/ports/file-reader.ts';

export interface WebAddress {
  address: string;
  family: 4 | 6;
}

export type ResolveAddresses = (hostname: string) => Promise<readonly WebAddress[]>;

function webError(code: string): FileReadError {
  const error = new FileReadError(code);
  error.name = 'WebFetchError';
  return error;
}

export function normalizedHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

export function isPublicAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

export async function resolveAddressesFromDns(hostname: string): Promise<readonly WebAddress[]> {
  let records: readonly WebAddress[];
  try {
    records = (await dnsLookup(normalizedHostname(hostname), { all: true, verbatim: true })).map(
      ({ address, family }) => ({ address, family: family === 6 ? 6 : 4 }),
    );
  } catch {
    throw webError('web-fetch-dns-failed');
  }
  if (records.length === 0) throw webError('web-fetch-dns-failed');
  return records;
}

export function createPinnedAgent(hostname: string, addresses: readonly WebAddress[]): Agent {
  const expectedHostname = normalizedHostname(hostname);
  return new Agent({
    connect: {
      lookup(requestedHostname, options, callback) {
        if (normalizedHostname(requestedHostname) !== expectedHostname) {
          callback(Object.assign(new Error('web-fetch-origin-changed'), { code: 'EACCES' }), '', 4);
          return;
        }
        if (typeof options === 'object' && options.all) {
          callback(
            null,
            addresses.map((record) => ({ ...record })),
          );
          return;
        }
        const address = addresses[0];
        if (!address) {
          callback(Object.assign(new Error('web-fetch-dns-failed'), { code: 'EACCES' }), '', 4);
          return;
        }
        callback(null, address.address, address.family);
      },
    },
  });
}

export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw signal.reason;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
