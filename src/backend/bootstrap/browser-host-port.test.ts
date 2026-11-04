import assert from 'node:assert/strict';
import test from 'node:test';
import { createBrowserHostPort } from './browser-host-port.ts';
import { BrowserError, type BrowserHostRequest } from '../../shared/contracts/browser.ts';
import { createBrowserService } from '../../application/browser/browser-service.ts';

const state: BrowserHostRequest = { action: 'control-state', sessionId: 's', runId: 'r' };
const action: BrowserHostRequest = {
  action: 'execute',
  sessionId: 's',
  runId: 'r',
  tool: 'BrowserAct',
  input: { pageId: 'p', action: 'click', observationId: 'o', ref: 'e' },
  origins: [],
  full: true,
  interactive: true,
};

test('control-state timeout degrades the model notice without cancelling the run; late replies are ignored', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent: Parameters<Parameters<typeof createBrowserHostPort>[0]>[0][] = [];
  const port = createBrowserHostPort((event) => sent.push(event));
  const service = createBrowserService({
    store: {} as Parameters<typeof createBrowserService>[0]['store'],
    host: port,
    screenshot: async () => {
      throw Error('unused');
    },
  });
  const notice = service.modelContext({ sessionId: 's', runId: 'r' });
  t.mock.timers.tick(2000);
  assert.match(String((await notice)[0]!.content), /state is unavailable/);
  assert.deepEqual(
    sent.map((event) => event.type),
    ['browser-request'],
  );
  const next = service.modelContext({ sessionId: 's', runId: 'r' });
  port.receive(1, { control: { state: 'revoked' } });
  port.receive(2, { control: { state: 'owned', pageId: 'p' } });
  assert.match(String((await next)[0]!.content), /owns pageId="p"/);
  t.mock.timers.tick(30000);
  assert.ok(sent.every((event) => event.type === 'browser-request'));
});

test('action timeouts and cancellation retain uncertain outcomes and revoke fencing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent: Parameters<Parameters<typeof createBrowserHostPort>[0]>[0][] = [];
  const port = createBrowserHostPort((event) => sent.push(event));
  const timeout = assert.rejects(
    port.request(action),
    (error) =>
      error instanceof BrowserError &&
      error.code === 'browser-transport-timeout' &&
      error.uncertain,
  );
  t.mock.timers.tick(2000);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(28000);
  await timeout;
  const abort = new AbortController();
  const cancelled = assert.rejects(
    port.request(action, abort.signal),
    (error) =>
      error instanceof BrowserError &&
      error.code === 'browser-operation-cancelled' &&
      error.uncertain,
  );
  abort.abort();
  await cancelled;
  assert.deepEqual(
    sent.filter((event) => event.type === 'browser-cancel'),
    [
      { type: 'browser-cancel', runId: 'r' },
      { type: 'browser-cancel', runId: 'r' },
    ],
  );
});

test('status cancellation and port shutdown clear pending queries without creating uncertain actions', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent: Parameters<Parameters<typeof createBrowserHostPort>[0]>[0][] = [];
  const port = createBrowserHostPort((event) => sent.push(event));
  const abort = new AbortController();
  const cancelled = assert.rejects(
    port.request(state, abort.signal),
    (error) =>
      error instanceof BrowserError &&
      !error.uncertain &&
      error.code === 'browser-state-unavailable',
  );
  abort.abort();
  await cancelled;
  const query = assert.rejects(
    port.request(state),
    (error) => error instanceof BrowserError && !error.uncertain,
  );
  const operation = assert.rejects(
    port.request(action),
    (error) => error instanceof BrowserError && error.uncertain,
  );
  port.close();
  await Promise.all([query, operation]);
  t.mock.timers.tick(30000);
  assert.ok(sent.every((event) => event.type === 'browser-request'));
});
