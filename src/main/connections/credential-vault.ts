import {
  GITHUB_AUTHORIZATIONS_URL,
  GITHUB_INSTALL_URL,
} from '../../shared/contracts/connections.ts';
import { timingSafeEqual } from 'node:crypto';
import {
  connectionHostRequestSchema,
  NOTION_GATEWAY,
  type ConnectionHostReply,
} from '../../shared/contracts/connections.ts';

const legacyGateway = 'https://limea-oauth-relay.ky2569ly.workers.dev';

/** Only the trusted utility process can access this vault. No renderer IPC exposes it. */
export function createConnectionVault(options: {
  available(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
  browse(url: string): Promise<void>;
}) {
  return async (raw: unknown): Promise<ConnectionHostReply> => {
    try {
      const input = connectionHostRequestSchema.parse(raw);
      if (!options.available()) return { ok: false, code: 'connection-vault-unavailable' };
      if (input.action === 'check') return { ok: true, value: '' };
      if (input.action === 'browse') {
        const url = new URL(input.url);
        if (input.registration === 'github') {
          if (
            ![
              'https://github.com/login/device',
              GITHUB_AUTHORIZATIONS_URL,
              GITHUB_INSTALL_URL,
            ].includes(url.href)
          )
            throw new Error();
          await options.browse(url.href);
          return { ok: true, value: '' };
        }
        const google =
          url.origin === 'https://accounts.google.com' &&
          url.pathname === '/o/oauth2/v2/auth' &&
          url.searchParams.get('scope') === 'https://www.googleapis.com/auth/gmail.modify' &&
          url.searchParams.get('code_challenge_method') === 'S256' &&
          /^[\w-]{43}$/.test(url.searchParams.get('code_challenge') ?? '');
        const todoist =
          url.origin === 'https://todoist.com' &&
          url.pathname === '/oauth/authorize' &&
          url.searchParams.get('scope') === 'data:read_write,data:delete';
        const dida365 =
          url.origin === 'https://dida365.com' &&
          url.pathname === '/oauth/authorize' &&
          url.searchParams.get('scope') === 'tasks:read tasks:write';
        const baiduNetdisk =
          url.origin === 'https://openapi.baidu.com' &&
          url.pathname === '/oauth/2.0/authorize' &&
          url.searchParams.get('scope') === 'basic,netdisk' &&
          url.searchParams.get('display') === 'page';
        if (
          google !== (input.registration === 'google') ||
          todoist !== (input.registration === 'todoist') ||
          dida365 !== (input.registration === 'dida365') ||
          baiduNetdisk !== (input.registration === 'baidu-netdisk') ||
          (!google &&
            !todoist &&
            !dida365 &&
            !baiduNetdisk &&
            (url.origin !== 'https://api.notion.com' || url.pathname !== '/v1/oauth/authorize')) ||
          [...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length !== 1) ||
          url.username ||
          url.password ||
          url.hash ||
          url.searchParams.get('response_type') !== 'code' ||
          url.searchParams.get('redirect_uri') !==
            `${NOTION_GATEWAY}/v1/registrations/${google ? 'google' : todoist ? 'todoist' : dida365 ? 'dida365' : baiduNetdisk ? 'baidu-netdisk' : 'notion'}/callback` ||
          !url.searchParams.get('state') ||
          !url.searchParams.get('client_id')
        )
          throw new Error();
        await options.browse(url.href);
        return { ok: true, value: '' };
      }
      const binding = JSON.stringify(input.binding);
      if (input.action === 'seal')
        return {
          ok: true,
          value: options
            .encrypt(JSON.stringify({ version: 1, binding, value: input.value }))
            .toString('base64'),
        };
      const envelope = JSON.parse(options.decrypt(Buffer.from(input.ciphertext, 'base64'))) as {
        version: unknown;
        binding: string;
        value: string;
      };
      // Existing encrypted records retain their original gateway binding after the domain move.
      // Only reads accept that exact legacy binding; new records use the current gateway.
      const expectedBindings = [
        Buffer.from(binding),
        ...(input.binding.registration === 'github' ||
        input.binding.registration === 'dida365' ||
        input.binding.registration === 'baidu-netdisk'
          ? []
          : [Buffer.from(JSON.stringify({ ...input.binding, gateway: legacyGateway }))]),
      ];
      const actual = Buffer.from(envelope.binding);
      if (
        envelope.version !== 1 ||
        !expectedBindings.some(
          (expected) => actual.length === expected.length && timingSafeEqual(actual, expected),
        ) ||
        typeof envelope.value !== 'string'
      )
        throw new Error();
      return { ok: true, value: envelope.value };
    } catch {
      return { ok: false, code: 'connection-vault-failed' };
    }
  };
}
