import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ConnectionError, GMAIL_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import type { ConnectionHttpRequest } from '@limea/plugin-api';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';

export const gmailOrigin = 'https://gmail.googleapis.com';
const prefix = '/gmail/v1/users/me/';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const compose = z.strictObject({
  to: z.array(z.email().max(254)).min(1).max(20),
  subject: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\r\n]+$/),
  text: z.string().min(1).max(10000),
});
const labels = z.strictObject({
  messageId: id,
  change: z.enum(['mark_read', 'mark_unread', 'star', 'unstar', 'archive', 'move_to_inbox']),
});
const labelChange = {
  mark_read: { removeLabelIds: ['UNREAD'] },
  mark_unread: { addLabelIds: ['UNREAD'] },
  star: { addLabelIds: ['STARRED'] },
  unstar: { removeLabelIds: ['STARRED'] },
  archive: { removeLabelIds: ['INBOX'] },
  move_to_inbox: { addLabelIds: ['INBOX'] },
} as const;
const writeIds = ['create_draft', 'send_message', 'change_message', 'trash_message'] as const;
const names = new Map(writeIds.map((id) => [pluginToolName(GMAIL_PLUGIN_ID, id), id]));
export const isGmailWriteTool = (name: string) => names.has(name as `plugin_${string}`);

export function canonicalGmailWrite(raw: unknown) {
  try {
    const { method, path, body } = z
      .strictObject({
        method: z.literal('POST'),
        path: z.string(),
        body: z.record(z.string(), z.unknown()),
      })
      .parse(raw);
    let checked: Record<string, unknown>;
    if ([prefix + 'drafts', prefix + 'messages/send'].includes(path)) checked = compose.parse(body);
    else if (/^\/gmail\/v1\/users\/me\/messages\/[\w-]{1,128}\/modify$/.test(path)) {
      const value = z.strictObject({ change: labels.shape.change }).parse(body);
      checked = value;
    } else if (/^\/gmail\/v1\/users\/me\/messages\/[\w-]{1,128}\/trash$/.test(path))
      checked = z.strictObject({}).parse(body);
    else throw new Error();
    const bodyText = JSON.stringify(checked);
    const hash = createHash('sha256')
      .update(JSON.stringify([method, path, checked]))
      .digest('hex');
    return { method, path, body: checked, bodyText, hash };
  } catch {
    throw new ConnectionError('connection-invalid-write');
  }
}

export function resolveGmailToolWrite(name: string, input: unknown) {
  const tool = names.get(name as `plugin_${string}`);
  if (tool === 'create_draft' || tool === 'send_message')
    return canonicalGmailWrite({
      method: 'POST',
      path: prefix + (tool === 'create_draft' ? 'drafts' : 'messages/send'),
      body: compose.parse(input),
    });
  if (tool === 'change_message') {
    const value = labels.parse(input);
    return canonicalGmailWrite({
      method: 'POST',
      path: prefix + 'messages/' + value.messageId + '/modify',
      body: { change: value.change },
    });
  }
  if (tool === 'trash_message') {
    const value = z.strictObject({ messageId: id }).parse(input);
    return canonicalGmailWrite({
      method: 'POST',
      path: prefix + 'messages/' + value.messageId + '/trash',
      body: {},
    });
  }
  throw new ConnectionError('connection-write-denied');
}

export async function gmailWireBody(input: ReturnType<typeof canonicalGmailWrite>) {
  if (input.path.endsWith('/modify'))
    return JSON.stringify(labelChange[labels.shape.change.parse(input.body['change'])]);
  if (input.path.endsWith('/trash')) return undefined;
  const { default: MailComposer } = await import('nodemailer/lib/mail-composer/index.js');
  const { to, subject, text } = compose.parse(input.body);
  const bytes = await new MailComposer({
    to,
    subject,
    text,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
    .compile()
    .build();
  const message = { raw: bytes.toString('base64url') };
  return JSON.stringify(input.path.endsWith('/drafts') ? { message } : message);
}

export function checkGmailRead(input: ConnectionHttpRequest): 'search' | 'page' {
  try {
    const url = new URL(input.url);
    if (
      input.provider !== 'google' ||
      input.method !== 'GET' ||
      input.body !== undefined ||
      Object.keys(input.headers ?? {}).length ||
      url.origin !== gmailOrigin ||
      url.username ||
      url.password ||
      url.hash ||
      input.url.length > 4096
    )
      throw new Error();
    const pairs = [...url.searchParams];
    const params = Object.fromEntries(pairs);
    if (pairs.length !== Object.keys(params).length) throw new Error();
    if (url.pathname === prefix + 'messages') {
      z.strictObject({
        q: z.string().max(512).optional(),
        maxResults: z.coerce.number().int().min(1).max(10),
        pageToken: z.string().min(1).max(512).optional(),
      }).parse(params);
      return 'search';
    }
    if (/^\/gmail\/v1\/users\/me\/(messages|threads)\/[\w-]{1,128}$/.test(url.pathname)) {
      z.strictObject({ format: z.enum(['metadata', 'full']) }).parse(params);
      return 'page';
    }
    if (url.pathname === prefix + 'labels' && !url.search) return 'search';
    throw new Error();
  } catch {
    throw new ConnectionError('connection-invalid-read');
  }
}
