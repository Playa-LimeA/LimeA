import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalGmailWrite,
  checkGmailRead,
  gmailWireBody,
  resolveGmailToolWrite,
} from './gmail-operations.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
const mail = { to: ['reader@example.org'], subject: '测试', text: 'Hello' };
test('Gmail scopes the approved recipient, subject and body and uses MIME for the wire request', async () => {
  const approved = resolveGmailToolWrite(pluginToolName('connectors.gmail', 'send_message'), mail);
  const path = '/gmail/v1/users/me/messages/send';
  const received = canonicalGmailWrite({
    path,
    method: 'POST',
    body: { text: mail.text, to: mail.to, subject: mail.subject },
  });
  assert.equal(received.hash, approved.hash);
  assert.notEqual(
    canonicalGmailWrite({ path, method: 'POST', body: { ...mail, to: ['other@example.org'] } })
      .hash,
    approved.hash,
  );
  const raw = Buffer.from(JSON.parse((await gmailWireBody(received))!).raw, 'base64url').toString();
  assert.match(raw, /To: reader@example.org/);
  assert.match(raw, /Hello/);
  assert.throws(() =>
    canonicalGmailWrite({
      path,
      method: 'POST',
      body: { ...mail, subject: 'a\r\nBcc: recipient@example.org' },
    }),
  );
  assert.throws(() =>
    canonicalGmailWrite({ path, method: 'POST', body: { ...mail, bcc: ['other@example.org'] } }),
  );
});
test('Gmail rejects foreign token destinations, other mailboxes and unsupported GET parameters', () => {
  const base = 'https://gmail.googleapis.com/gmail/v1/users/me/';
  for (const url of [
    'https://example.org/labels',
    base.replace('/me/', '/another/') + 'labels',
    base + 'labels?access_token=x',
    base + 'messages?maxResults=2&maxResults=10',
    base + 'settings/filters',
  ])
    assert.throws(() => checkGmailRead({ provider: 'google', method: 'GET', url }));
  assert.equal(
    checkGmailRead({
      provider: 'google',
      method: 'GET',
      url: base + 'messages?maxResults=5&q=in%3Ainbox',
    }),
    'search',
  );
});
