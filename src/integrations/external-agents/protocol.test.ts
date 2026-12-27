import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { text as streamText } from 'node:stream/consumers';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { ExternalWorkStore } from '../../application/ports/external-work-store.ts';
import { startWindowsAgentProcess } from '../../infrastructure/external-agents/windows-process.ts';
import { runAcp } from './acp.ts';
import { runClaude } from './claude.ts';
import { startClaudeApproval } from './claude-approval.ts';
import { createExternalAgentHostReader, isExternalAgentHostRestart } from './host-identity.ts';
import { runCodex } from './codex.ts';
import { isApprovalSummaryDisplayable, type AgentProtocolTurn } from './protocol-types.ts';
import { createExternalWorkRuntime } from './runtime.ts';
import { createExternalAgentSettings } from './settings.ts';

type Wire = {
  id?: number;
  jsonrpc?: string;
  method?: string;
  type?: string;
  params?: { sessionId?: string };
  session_id?: string;
};

function fixture(handler: (message: Wire, send: (message: unknown) => void) => void) {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  const abort = new AbortController();
  const texts: string[] = [];
  const sessions: string[] = [];
  const lines = createInterface({ input });
  lines.on('line', (line) =>
    handler(JSON.parse(line) as Wire, (message) => output.write(JSON.stringify(message) + '\n')),
  );
  const turn: AgentProtocolTurn = {
    cwd: 'C:\\project',
    nativeSessionId: null,
    accountId: null,
    content: 'Read the project notes',
    signal: abort.signal,
    output: { stdin: input, stdout: output, stderr },
    session(id) {
      sessions.push(id);
      return Promise.resolve();
    },
    text(value) {
      texts.push(value);
    },
    reasoning() {},
    turn() {
      return Promise.resolve();
    },
    approval() {
      return Promise.resolve('deny');
    },
    approvalResolved() {
      return Promise.resolve();
    },
  };
  return {
    turn,
    texts,
    sessions,
    close() {
      lines.close();
      input.destroy();
      output.destroy();
      stderr.destroy();
    },
  };
}

test(
  'ACP records the new session before sending and suppresses another session output',
  { timeout: 3000 },
  async () => {
    const mock = fixture((message, send) => {
      const reply = (result: unknown) => send({ jsonrpc: '2.0', id: message.id, result });
      if (message.method === 'initialize')
        reply({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
      if (message.method === 'session/new') reply({ sessionId: 'ours' });
      if (message.method === 'session/prompt') {
        assert.deepEqual(mock.sessions, ['ours']);
        const update = (sessionId: string, text: string) =>
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
            },
          });
        update('unrelated', 'foreign');
        update('ours', 'ok');
        reply({ stopReason: 'end_turn' });
      }
    });
    try {
      assert.equal(await runAcp('opencode', mock.turn), 'completed');
      assert.deepEqual(mock.texts, ['ok']);
    } finally {
      mock.close();
    }
  },
);

test(
  'Codex verifies the native account before sending a resume request',
  { timeout: 3000 },
  async () => {
    const requested: string[] = [];
    const mock = fixture((message, send) => {
      if (!message.id || !message.method) return;
      requested.push(message.method);
      const result =
        message.method === 'account/read'
          ? { account: { type: 'chatgpt', email: 'different@example.invalid' } }
          : {};
      send({ id: message.id, result });
    });
    try {
      await assert.rejects(
        runCodex({ ...mock.turn, nativeSessionId: 'old', accountId: 'other' }),
        /external-agent-account-changed/,
      );
      assert.deepEqual(requested, ['initialize', 'account/read']);
    } finally {
      mock.close();
    }
  },
);

test('Claude can initialize only after the initial user message', { timeout: 3000 }, async () => {
  const mock = fixture((message, send) => {
    if (message.type !== 'user') return;
    assert.deepEqual(mock.sessions, ['saved-before-wire']);
    assert.equal(message.session_id, 'saved-before-wire');
    send({ type: 'system', subtype: 'init', session_id: 'saved-before-wire' });
    send({
      type: 'result',
      subtype: 'success',
      session_id: 'saved-before-wire',
      is_error: false,
      result: 'ok',
    });
  });
  try {
    assert.equal(await runClaude(mock.turn, 'saved-before-wire'), 'completed');
    assert.deepEqual(mock.texts, ['ok']);
  } finally {
    mock.close();
  }
});

test(
  'Codex file approval displays the matched changes and rejects a root grant',
  { timeout: 3000 },
  async () => {
    const protectedItems: string[] = [];
    const approvals: string[] = [];
    const threadId = 'ours';
    const turnId = 'one-turn';
    const mock = fixture((message, send) => {
      if (message.id === 80 || message.id === 81) {
        const decision = (message as Wire & { result?: { decision?: string } }).result?.decision;
        protectedItems.push(decision ?? 'no-decision');
        if (protectedItems.length === 2)
          send({
            method: 'turn/completed',
            params: { threadId, turn: { id: turnId, status: 'completed' } },
          });
        return;
      }
      if (!message.id || !message.method) return;
      switch (message.method) {
        case 'initialize':
          send({ id: message.id, result: {} });
          return;
        case 'account/read':
          send({ id: message.id, result: { account: { type: 'apiKey' } } });
          return;
        case 'thread/start':
          send({ id: message.id, result: { thread: { id: threadId } } });
          return;
        case 'turn/start': {
          send({ id: message.id, result: { turn: { id: turnId } } });
          send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
          const itemId = 'file-change';
          send({
            method: 'item/started',
            params: {
              threadId,
              turnId,
              item: {
                id: itemId,
                type: 'fileChange',
                changes: [{ path: 'C:/project/notes.md', diff: '+note' }],
              },
            },
          });
          send({
            id: 80,
            method: 'item/fileChange/requestApproval',
            params: { threadId, turnId, itemId },
          });
          send({
            id: 81,
            method: 'item/fileChange/requestApproval',
            params: { threadId, turnId, itemId, grantRoot: 'C:/project' },
          });
          return;
        }
      }
    });
    try {
      const result = await runCodex({
        ...mock.turn,
        approval(_request, _kind, summary) {
          approvals.push(summary);
          return Promise.resolve('allow');
        },
      });
      assert.equal(result, 'completed');
      assert.equal(approvals.length, 1);
      assert.match(approvals[0] ?? '', /notes\.md/);
      assert.match(approvals[0] ?? '', /\+note/);
      assert.deepEqual(protectedItems.sort(), ['accept', 'decline']);
    } finally {
      mock.close();
    }
  },
);

test('approval summaries with credential fields are ineligible for storage', () => {
  for (const field of ['token', 'refresh_token', 'id_token', 'sessionToken', 'GITHUB_TOKEN']) {
    assert.equal(isApprovalSummaryDisplayable(JSON.stringify({ [field]: 'fixture' })), false);
  }
  assert.equal(isApprovalSummaryDisplayable('REFRESH_TOKEN=fixture'), false);
  assert.equal(isApprovalSummaryDisplayable('{"max_tokens":12,"path":"notes.txt"}'), true);
});

test(
  'concurrent Claude preparation shares project recovery without querying the CLI account',
  { skip: process.platform !== 'win32' || process.arch !== 'x64' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-claude-prepare-'));
    try {
      const executable = join(directory, 'claude-fixture.exe');
      await writeFile(executable, 'simulated program');
      const calls: string[][] = [];
      const probe = async (_launch: unknown, args: readonly string[]) => {
        calls.push([...args]);
        return { stdout: args[0] === '--version' ? '2.1.158' : '{"loggedIn":false}', stderr: '' };
      };
      const settings = createExternalAgentSettings(directory, { probe });
      await settings.update('claude', executable);
      const { revision } = await settings.resolve('claude');
      assert.deepEqual(calls.splice(0), [['--version'], ['auth', 'status']]);
      const releaseRecovery = Promise.withResolvers<void>();
      let recoveries = 0;
      const store = {
        async listExternalRunClaims() {
          recoveries++;
          await releaseRecovery.promise;
          return [];
        },
      } as ExternalWorkStore;
      const runtime = createExternalWorkRuntime({
        store,
        settings,
        probe,
        nativeResources: resolve('node_modules/.cache/limea-command-native/win32-x64'),
        controlDirectory: join(directory, 'control'),
      });
      const input = {
        selection: { agentId: 'claude' as const, profileId: 'claude', profileRevision: revision },
        binding: null,
        workspaceId: 'project',
        workspaceRoot: directory,
        projectRevision: 1,
      };
      const preparations = Promise.all([runtime.prepare(input), runtime.prepare(input)]);
      releaseRecovery.resolve();
      const [first, second] = await preparations;
      assert.equal(recoveries, 1);
      assert.equal(first.projectKey, second.projectKey);
      assert.deepEqual(calls, []);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

const nativeClaude = process.env.LIMEA_TEST_CLAUDE_EXE;
test(
  'the installed Claude CLI sends a permission prompt through the local HTTP bridge',
  {
    skip: !nativeClaude || process.platform !== 'win32' || process.arch !== 'x64',
    timeout: 30_000,
  },
  async () => {
    assert.ok(nativeClaude && isAbsolute(nativeClaude));
    const executable = await realpath(nativeClaude);
    const directory = await mkdtemp(join(tmpdir(), 'limea-claude-native-'));
    const project = join(directory, 'project');
    const target = join(project, 'fixture-denied.txt');
    const config = join(directory, '.claude');
    const appData = join(directory, 'appdata');
    const mock = fixture(() => {});
    const approvals: string[] = [];
    let requestCount = 0;
    let toolPromptSent = false;
    const model = createServer(async (request, response) => {
      if (request.url?.includes('/messages/count_tokens')) {
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":100}');
        return;
      }
      if (!request.url?.startsWith('/v1/messages')) {
        response.writeHead(404).end();
        return;
      }
      const body = JSON.parse(await streamText(request)) as {
        model: string;
        tools?: { name: string }[];
      };
      requestCount++;
      const first = !toolPromptSent && body.tools?.some(({ name }) => name === 'Write');
      if (first) toolPromptSent = true;
      const usage = { input_tokens: 100, output_tokens: 20 };
      const message = {
        id: 'msg_fixture_' + requestCount,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      };
      const content_block = first
        ? { type: 'tool_use', id: 'toolu_fixture', name: 'Write', input: {} }
        : { type: 'text', text: '' };
      const delta = first
        ? {
            type: 'input_json_delta',
            partial_json: JSON.stringify({ file_path: target, content: 'fixture' }),
          }
        : { type: 'text_delta', text: 'Fixture complete.' };
      const events = [
        { type: 'message_start', message },
        { type: 'content_block_start', index: 0, content_block },
        { type: 'content_block_delta', index: 0, delta },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: first ? 'tool_use' : 'end_turn', stop_sequence: null },
          usage,
        },
        { type: 'message_stop' },
      ];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      );
    });
    const bridge = await startClaudeApproval(() => ({
      ...mock.turn,
      async approval(_id, kind, summary) {
        assert.equal(kind, 'tool');
        approvals.push(summary);
        return 'deny';
      },
    }));
    try {
      await Promise.all([project, config, appData].map((path) => mkdir(path)));
      const mcp = join(directory, 'mcp.json');
      await writeFile(mcp, JSON.stringify(bridge.config));
      model.listen(0, '127.0.0.1');
      await once(model, 'listening');
      const address = model.address();
      assert.ok(address && typeof address !== 'string');
      const timeout = AbortSignal.timeout(20_000);
      const agent = await startWindowsAgentProcess({
        executable,
        args: [
          '-p',
          '--input-format',
          'stream-json',
          '--output-format',
          'stream-json',
          '--verbose',
          '--mcp-config',
          mcp,
          '--strict-mcp-config',
          '--permission-prompt-tool',
          'mcp__limea_permissions__approve',
          '--setting-sources',
          '',
          '--permission-mode',
          'default',
          '--model',
          'claude-haiku-4-5-20251001',
          '--max-turns',
          '2',
          '--tools',
          'Write',
        ],
        cwd: project,
        env: {
          SystemRoot: process.env.SystemRoot,
          SystemDrive: process.env.SystemDrive,
          ComSpec: process.env.ComSpec,
          PATH: process.env.PATH,
          HOME: directory,
          USERPROFILE: directory,
          TEMP: directory,
          TMP: directory,
          APPDATA: appData,
          LOCALAPPDATA: appData,
          CLAUDE_CONFIG_DIR: config,
          DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_AUTOUPDATER: '1',
          MCP_TIMEOUT: '5000',
          HTTP_PROXY: 'http://127.0.0.1:9',
          HTTPS_PROXY: 'http://127.0.0.1:9',
          NO_PROXY: '127.0.0.1,localhost',
          ANTHROPIC_API_KEY: 'fixture-only',
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + address.port,
        },
        nativeResources: resolve('node_modules/.cache/limea-command-native/win32-x64'),
        controlDirectory: join(directory, 'control'),
        launchId: randomUUID(),
        signal: timeout,
        persistIdentity: () => Promise.resolve(),
      });
      const stop = () => void agent.stop();
      timeout.addEventListener('abort', stop, { once: true });
      try {
        agent.stdin.end(
          JSON.stringify({
            type: 'user',
            message: {
              role: 'user',
              content: [{ type: 'text', text: 'Write only the fixture file.' }],
            },
          }) + '\n',
        );
        const [exit, stdout, stderr] = await Promise.all([
          agent.exited,
          streamText(agent.stdout),
          streamText(agent.stderr),
        ]);
        assert.ok(exit.treeExited && exit.exitCode === 0, stderr);
        const frames = stdout
          .trim()
          .split(/\r?\n/)
          .map((line) => JSON.parse(line));
        const servers = frames.find((frame) => frame.subtype === 'init')?.mcp_servers;
        assert.ok(Array.isArray(servers));
        assert.equal(servers.length, 1);
        const [server] = servers;
        assert.equal(server.name, 'limea_permissions');
        assert.equal(server.status, 'connected');
        // 新版 Claude Code 会标注由 --mcp-config 注入的服务来源。
        if (server.source !== undefined) assert.equal(server.source, 'dynamic');
        const result = frames.findLast((frame) => frame.type === 'result');
        assert.equal(result?.permission_denials?.length, 1);
        assert.equal(approvals.length, 1);
        const summary = approvals[0];
        assert.ok(summary?.startsWith('Write\n'));
        assert.deepEqual(JSON.parse(summary.slice('Write\n'.length)), {
          file_path: target,
          content: 'fixture',
        });
        assert.ok(requestCount >= 2);
        await assert.rejects(access(target), { code: 'ENOENT' });
      } finally {
        timeout.removeEventListener('abort', stop);
        await agent.stop();
      }
    } finally {
      bridge.close();
      mock.close();
      model.closeAllConnections();
      model.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 70 });
    }
  },
);

test(
  'the Claude bridge uses host approval only for authenticated tool calls',
  { timeout: 5000 },
  async () => {
    const mock = fixture(() => {});
    const summaries: string[] = [];
    const bridge = await startClaudeApproval(() => ({
      ...mock.turn,
      async approval(requestId, kind, summary) {
        assert.ok(requestId);
        assert.equal(kind, 'tool');
        summaries.push(summary);
        return summaries.length === 1 ? 'allow' : 'deny';
      },
    }));
    const { url, headers } = bridge.config.mcpServers.limea_permissions;
    const client = new Client({ name: 'fixture', version: '1' });
    const params = {
      name: 'approve',
      arguments: { tool_name: 'Write', input: { path: 'notes.txt' } },
    };
    try {
      const forbidden = await fetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }),
      });
      assert.equal(forbidden.status, 403);
      assert.equal(summaries.length, 0);

      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
      );
      assert.equal((await client.listTools()).tools[0]?.name, 'approve');
      async function call(
        args: { tool_name: string; input: Record<string, unknown> } = params.arguments,
      ) {
        const result = await client.callTool({ name: params.name, arguments: args });
        assert.notEqual(result.isError, true);
        assert.equal(result.structuredContent, undefined);
        assert.equal(result.content.length, 1);
        const response = result.content[0];
        assert.ok(response?.type === 'text');
        return JSON.parse(response.text);
      }
      const denied = { behavior: 'deny', message: 'Permission was not granted.' };
      assert.deepEqual(await call(), { behavior: 'allow', updatedInput: { path: 'notes.txt' } });
      assert.deepEqual(await call(), denied);
      assert.deepEqual(
        await call({ tool_name: 'Write', input: { path: 'notes.txt', refresh_token: 'fixture' } }),
        denied,
      );
      assert.deepEqual(summaries, ['Write\n{"path":"notes.txt"}', 'Write\n{"path":"notes.txt"}']);
    } finally {
      await client.close();
      bridge.close();
      mock.close();
    }
  },
);

test('concurrent host checks share the initial query and a later call retries missing evidence', async () => {
  const firstQuery = Promise.withResolvers<null>();
  const host = { hostId: 'same-host', bootedAt: 1000 };
  let calls = 0;
  const check = createExternalAgentHostReader(() => {
    calls++;
    return calls === 1 ? firstQuery.promise : Promise.resolve(host);
  });
  const first = check();
  assert.equal(check(), first);
  assert.equal(calls, 1);
  firstQuery.resolve(null);
  assert.equal(await first, null);
  const successful = check();
  assert.deepEqual(await successful, host);
  assert.equal(check(), successful);
  assert.equal(calls, 2);
});

test('release after reboot requires trusted evidence from the same machine and a later boot', () => {
  const original = { hostId: 'first', bootedAt: 1000, launchIntendedAt: 1500 };
  assert.equal(isExternalAgentHostRestart(original, { hostId: 'first', bootedAt: 2000 }), true);
  assert.equal(isExternalAgentHostRestart(original, { hostId: 'other', bootedAt: 2000 }), false);
  assert.equal(isExternalAgentHostRestart(original, { hostId: 'first', bootedAt: 1000 }), false);
  assert.equal(
    isExternalAgentHostRestart({ ...original, hostId: null }, { hostId: 'first', bootedAt: 2000 }),
    false,
  );
});
