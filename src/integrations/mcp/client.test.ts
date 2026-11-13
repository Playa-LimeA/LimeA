import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { SUBSCRIPTION_ID_META_KEY } from '@modelcontextprotocol/client';
import { mcpClientFactory, normalizeMcpResult } from './client.ts';
import { createMcpNetwork } from './network.ts';
import { MCP_LIMITS, type McpSnapshot } from '../../shared/contracts/mcp.ts';

const serverId = randomUUID();
const snapshot: McpSnapshot = {
  serverId,
  serverName: 'Fixture',
  url: 'https://example.com/mcp',
  configRevision: 1,
  catalogRevision: 1,
  credentialVersion: 1,
  generation: 'g',
  workspaceId: 'w',
  bindingRevision: 1,
  toolName: 'test',
  modelName: `mcp_${'a'.repeat(48)}`,
  definitionHash: 'a'.repeat(64),
  readOnly: false,
};
for (const modern of [false, true])
  test(
    `official client negotiates ${modern ? 'modern' : 'legacy'} HTTP, validates full schemas and never replays errors`,
    { timeout: 15000 },
    async (t) => {
      let calls = 0,
        behavior = 'success';
      let stream: ServerResponse | undefined, subscriptionId: string | undefined;
      let changed = 0,
        closed = 0;
      const event = (message: unknown) => `event: message\ndata: ${JSON.stringify(message)}\n\n`;
      const schema = {
        type: 'object',
        properties: {
          value: {
            oneOf: [
              { type: 'string', minLength: 2 },
              { type: 'integer', minimum: 1 },
            ],
          },
        },
        required: ['value'],
        additionalProperties: false,
      };
      const server = createServer(async (request, response) => {
        if (request.method === 'GET' && !modern) {
          stream = response;
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.write(': connected\n\n');
          return;
        }
        if (request.method !== 'POST') {
          response.writeHead(405).end();
          return;
        }
        let raw = '';
        for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw);
        if (body.id === undefined) {
          response.writeHead(202).end();
          return;
        }
        const send = (result: unknown, error?: unknown) => {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(error ? { error } : { result }) }),
          );
        };
        if (body.method === 'subscriptions/listen') {
          stream = response;
          subscriptionId = body.id;
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.write(
            event({
              jsonrpc: '2.0',
              method: 'notifications/subscriptions/acknowledged',
              params: {
                _meta: { [SUBSCRIPTION_ID_META_KEY]: subscriptionId },
                notifications: { toolsListChanged: true },
              },
            }),
          );
          return;
        }
        if (body.method === 'server/discover') {
          if (modern)
            send({
              resultType: 'complete',
              supportedVersions: ['2026-07-28'],
              capabilities: { tools: { listChanged: true } },
              ttlMs: 0,
              cacheScope: 'private',
            });
          else send(undefined, { code: -32601, message: 'unsupported' });
          return;
        }
        if (body.method === 'initialize') {
          send({
            protocolVersion: '2025-11-25',
            serverInfo: { name: 'Fixture', version: '1' },
            capabilities: { tools: { listChanged: true } },
          });
          return;
        }
        if (body.method === 'tools/list') {
          send({
            ...(modern ? { resultType: 'complete', ttlMs: 0, cacheScope: 'private' } : {}),
            tools: [
              {
                name: 'test',
                inputSchema: schema,
                outputSchema: {
                  type: 'object',
                  properties: { ok: { type: 'boolean' } },
                  required: ['ok'],
                },
              },
            ],
          });
          return;
        }
        if (body.method === 'tools/call') {
          calls++;
          if (behavior === 'timeout') return;
          if (behavior === 'header') {
            send(undefined, { code: -32020, message: 'header mismatch' });
            return;
          }
          if (behavior === 'input') {
            send({ resultType: 'input_required', inputRequests: {}, requestState: 'state' });
            return;
          }
          send({
            ...(modern ? { resultType: 'complete' } : {}),
            content: [
              { type: 'text', text: 'ok' },
              { type: 'image', mimeType: 'image/png', data: 'AAAA' },
            ],
            structuredContent: { ok: true },
            isError: behavior === 'error',
          });
          return;
        }
        send({});
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('address');
      const factory = mcpClientFactory(() => ({
        fetch: (_input, init) => fetch(`http://127.0.0.1:${address.port}/mcp`, init),
        close: async () => {},
      }));
      const client = await factory({
        serverId,
        url: snapshot.url,
        headers: {},
        signal: AbortSignal.timeout(5000),
        onClose: () => {
          closed++;
        },
        onToolsChanged: () => {
          changed++;
        },
      });
      t.after(async () => {
        await client.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });
      const [tool] = await client.discover(AbortSignal.timeout(5000));
      assert.ok(tool);
      assert.deepEqual(tool.inputSchema, schema);
      assert.throws(() => client.validate(tool, { value: 'x' }));
      assert.throws(() => client.validate(tool, { value: 2, extra: true }));
      client.validate(tool, { value: 2 });
      const output = await client.call(
        tool,
        { value: 2 },
        snapshot,
        new AbortController().signal,
        1000,
      );
      assert.deepEqual(output.structuredContent, { ok: true });
      assert.deepEqual(output.omitted, ['image']);
      assert.equal(calls, 1);
      assert.ok(stream, 'advertised tool-list notifications have a live stream');
      stream.write(
        event({
          jsonrpc: '2.0',
          method: 'notifications/tools/list_changed',
          params: modern ? { _meta: { [SUBSCRIPTION_ID_META_KEY]: subscriptionId } } : {},
        }),
      );
      for (let i = 0; !changed && i < 50; i++) await delay(10);
      assert.equal(changed, 1);
      assert.equal(closed, 0);
      stream.end();
      for (let i = 0; !closed && i < 50; i++) await delay(10);
      assert.equal(closed, 1, 'remote stream end revokes the connection');
      for (const next of ['error', 'header', ...(modern ? ['input'] : []), 'timeout']) {
        behavior = next;
        const before = calls;
        await assert.rejects(
          client.call(
            tool,
            { value: 2 },
            snapshot,
            new AbortController().signal,
            next === 'timeout' ? 50 : 1000,
          ),
        );
        assert.equal(calls, before + 1, `${next} must send exactly once`);
      }
    },
  );
test('normalization bounds all retained data and labels omitted binary/link content', () => {
  const result = normalizeMcpResult(
    {
      content: [
        { type: 'resource_link', uri: 'https://example.com/file' },
        { type: 'text', text: '中'.repeat(200000) },
      ],
      structuredContent: { large: 'x'.repeat(300000) },
    },
    snapshot,
  );
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= MCP_LIMITS.resultBytes);
  assert.equal(result.truncated, true);
  assert.ok(result.omitted.includes('resource_link'));
  assert.ok(result.omitted.includes('structuredContent'));
});
test('production network refuses local targets and endpoint changes before sending', async () => {
  const network = createMcpNetwork('https://127.0.0.1/mcp');
  await assert.rejects(network.fetch('https://127.0.0.1/mcp'), /mcp-public-network-required/);
  await assert.rejects(network.fetch('https://example.com/mcp'), /mcp-endpoint-changed/);
  await network.close();
});

test(
  'near-limit text followed by a tiny block terminates normalization',
  { timeout: 6000 },
  async (t) => {
    // Run outside the test event loop so an accidental synchronous infinite loop is killable.
    const worker = new Worker(
      `
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const { normalizeMcpResult } = await import(workerData.module);
      const value = normalizeMcpResult({ content: [
        { type: 'text', text: 'x'.repeat(261903) }, { type: 'text', text: 'abc' }
      ], structuredContent: { large: 'x'.repeat(300000) } }, workerData.snapshot);
      parentPort.postMessage({ bytes: Buffer.byteLength(JSON.stringify(value)), truncated: value.truncated });
    })();
  `,
      {
        eval: true,
        workerData: { module: new URL('./client.ts', import.meta.url).href, snapshot },
      },
    );
    t.after(() => worker.terminate());
    const [result] = await once(worker, 'message', { signal: AbortSignal.timeout(5000) });
    assert.ok(result.bytes <= MCP_LIMITS.resultBytes);
    assert.equal(result.truncated, true);
  },
);
