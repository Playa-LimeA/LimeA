import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrowserPage } from '../../../../../shared/contracts/browser.ts';
import { browserStatus } from './browser-status.ts';

const page = (
  pageId: string,
  status: BrowserPage['status'] = 'live',
  sessionId = 's',
): BrowserPage => ({
  pageId,
  sessionId,
  status,
  profileId: 'shared',
  title: pageId,
  url: `https://example.com/${pageId}`,
});

test('controlled page wins over display hint; release falls back to real page', () => {
  const reply = {
    pages: [page('visible'), page('controlled')],
    display: { pageId: 'visible', revision: 1 },
    states: [{ pageId: 'controlled', controlled: true, loading: false, zoomPercent: 100 }],
  };
  assert.equal(browserStatus(reply, 's')?.pageId, 'controlled');
  assert.equal(browserStatus(reply, 's')?.controlled, true);
  reply.states[0]!.controlled = false;
  assert.equal(browserStatus(reply, 's')?.pageId, 'visible');
  assert.equal(browserStatus(reply, 's')?.controlled, false);
});

test('closed and foreign pages are excluded; restored pages never claim live control', () => {
  const reply = {
    pages: [
      page('foreign', 'live', 'other'),
      page('closed', 'closed'),
      page('restored', 'suspended'),
    ],
    states: [{ pageId: 'restored', controlled: true, loading: false, zoomPercent: 100 }],
  };
  assert.deepEqual(browserStatus(reply, 's'), {
    pageId: 'restored',
    title: 'restored',
    url: 'https://example.com/restored',
    controlled: false,
  });
  assert.equal(browserStatus({ pages: [page('closed', 'closed')] }, 's'), null);
  assert.equal(browserStatus(reply, 'missing'), null);
  assert.equal(browserStatus({}, 's'), null);
});
