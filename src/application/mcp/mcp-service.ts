import { randomUUID } from 'node:crypto';
import { jsonSchema } from 'ai';
import type { McpClient, McpClientFactory } from '../ports/mcp-client.ts';
import type { McpStore } from '../ports/mcp-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolDefinition, ToolScope } from '../../harness/ports/tool.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import {
  MCP_LIMITS,
  McpError,
  mcpRequestSchema,
  mcpHeadersSchema,
  mcpInputSchema,
  mcpServerSchema,
  type McpApi,
  type McpServer,
  type McpBinding,
  type McpSnapshot,
  type McpHostRequest,
  type McpHostReply,
  type McpView,
} from '../../shared/contracts/mcp.ts';

export function createMcpService(options: {
  store: McpStore;
  client: McpClientFactory;
  host(request: McpHostRequest): Promise<McpHostReply>;
  approve(
    run: RunRecord,
    execution: ToolExecution,
    signal: AbortSignal,
    pending: () => Promise<void>,
    snapshot: McpSnapshot,
  ): Promise<ToolScope>;
}) {
  const { store } = options;
  let servers: McpServer[] = [],
    bindings: McpBinding[] = [],
    disposed = false;
  const runs = new Set<string>();
  // Only terminal dispatch owners enter this set. Never settle another live run.
  const pendingSettlements = new Set<string>();
  async function reconcile() {
    for (const runId of pendingSettlements) {
      await store.settleMcpCalls(runId);
      pendingSettlements.delete(runId);
    }
  }
  const connections = new Map<
    string,
    {
      generation: string;
      controller: AbortController;
      client: McpClient | undefined;
      promise: Promise<void>;
    }
  >();
  const errors = new Map<string, string>();
  const snapshots = new WeakSet<object>();
  const lifetime = new AbortController();
  let management = Promise.resolve();
  const reload = async () => {
    [servers, bindings] = await Promise.all([store.listMcpServers(), store.listMcpBindings()]);
  };
  const find = (id: string) => {
    const server = servers.find((s) => s.serverId === id && !s.removed);
    if (!server) throw new McpError('mcp-server-missing');
    return server;
  };
  async function host(request: McpHostRequest) {
    const result = await options.host(request);
    if (result.ok === false) throw new McpError(result.code);
    return result.value;
  }
  async function disconnect(id: string) {
    const connection = connections.get(id);
    if (!connection) return;
    connections.delete(id);
    connection.controller.abort();
    try {
      await store.disconnectMcpServer({ serverId: id, generation: connection.generation });
    } finally {
      await connection.client?.close().catch(() => {});
    }
  }
  function connect(id: string): Promise<void> {
    const old = connections.get(id);
    if (old) return old.promise;
    const server = find(id);
    const connection = {
      generation: randomUUID(),
      controller: new AbortController(),
      client: undefined as McpClient | undefined,
      promise: Promise.resolve(),
      ready: false,
    };
    connections.set(id, connection);
    errors.delete(id);
    connection.promise = (async () => {
      try {
        const signal = AbortSignal.any([
          lifetime.signal,
          connection.controller.signal,
          AbortSignal.timeout(MCP_LIMITS.connectMs),
        ]);
        const headers = server.encryptedHeaders
          ? mcpHeadersSchema.parse(
              JSON.parse(
                await host({
                  action: 'open',
                  binding: {
                    serverId: id,
                    endpoint: server.url,
                    credentialVersion: server.credentialVersion,
                    purpose: 'mcp-headers',
                  },
                  ciphertext: server.encryptedHeaders,
                }),
              ),
            )
          : {};
        signal.throwIfAborted();
        connection.client = await options.client({
          serverId: id,
          url: server.url,
          headers,
          signal,
          onClose: () => {
            void invalidate();
          },
          onToolsChanged: () => {
            void invalidate(true);
          },
        });
        const tools = await connection.client.discover(signal);
        signal.throwIfAborted();
        if (connections.get(id) !== connection || disposed)
          throw new McpError('mcp-config-changed');
        await store.publishMcpCatalog({
          serverId: id,
          expectedRevision: server.revision,
          generation: connection.generation,
          tools,
        });
        await reload();
        connection.ready = true;
      } catch (error) {
        connection.controller.abort();
        await connection.client?.close().catch(() => {});
        if (connections.get(id) === connection) {
          connections.delete(id);
          errors.set(id, error instanceof McpError ? error.code : 'mcp-connect-failed');
          await store.disconnectMcpServer({ serverId: id, generation: connection.generation });
        }
        throw new McpError(errors.get(id) ?? 'mcp-connect-failed', { cause: error });
      }
    })();
    async function invalidate(rediscover = false) {
      if (connections.get(id) !== connection) return;
      errors.set(id, 'mcp-disconnected');
      const reconnect = rediscover && connection.ready;
      const revision = find(id).revision;
      const bindingRevisions = () =>
        JSON.stringify(
          bindings
            .filter((b) => b.serverId === id)
            .map((b) => [b.workspaceId, b.revision])
            .sort(),
        );
      const expectedBindings = bindingRevisions();
      // disconnect revokes the generation synchronously, before any database work.
      const closing = disconnect(id).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const refresh = async () => {
        const outcome = await closing;
        if (outcome.ok === false) throw outcome.error;
        await reload();
        if (
          reconnect &&
          !disposed &&
          expectedBindings === bindingRevisions() &&
          servers.some((s) => s.serverId === id && !s.removed && s.revision === revision)
        )
          await connect(id);
      };
      const result = management.then(refresh, refresh);
      management = result.catch(() => {});
      try {
        await result;
      } catch {
        connection.controller.abort();
      }
    }
    return connection.promise;
  }
  function assertSnapshot(snapshot: McpSnapshot) {
    const server = find(snapshot.serverId),
      binding = bindings.find(
        (b) => b.serverId === server.serverId && b.workspaceId === snapshot.workspaceId,
      );
    const connection = connections.get(server.serverId);
    const selected = binding?.tools.find(
      (t) => t.name === snapshot.toolName && t.hash === snapshot.definitionHash,
    );
    if (
      !connection?.client ||
      connection.controller.signal.aborted ||
      connection.generation !== snapshot.generation ||
      server.generation !== snapshot.generation ||
      server.revision !== snapshot.configRevision ||
      server.credentialVersion !== snapshot.credentialVersion ||
      server.catalogRevision !== snapshot.catalogRevision ||
      server.url !== snapshot.url ||
      !binding?.enabled ||
      binding.revision !== snapshot.bindingRevision ||
      !selected ||
      selected.readOnly !== snapshot.readOnly
    )
      throw new McpError('mcp-config-changed');
    return { server, connection, client: connection.client };
  }
  async function view(workspaceId?: string): Promise<McpView> {
    await reload();
    return {
      servers: servers
        .filter((s) => !s.removed)
        .map(({ encryptedHeaders, ...server }) => ({
          ...server,
          hasCredentials: Boolean(encryptedHeaders),
          state:
            connections.get(server.serverId)?.client && server.generation
              ? 'connected'
              : connections.has(server.serverId)
                ? 'connecting'
                : 'disconnected',
          ...(errors.has(server.serverId) ? { error: errors.get(server.serverId)! } : {}),
        })),
      bindings: bindings.filter((b) => !workspaceId || b.workspaceId === workspaceId),
      calls: await store.listMcpUnresolved(),
    };
  }
  const api: McpApi = {
    request(value) {
      const input = mcpRequestSchema.parse(value);
      const action = async () => {
        if (disposed) throw new McpError('mcp-unavailable');
        await reconcile();
        await reload();
        if (input.action === 'list') return view(input.workspaceId);
        if (input.action === 'save') {
          const current = servers.find((s) => s.serverId === input.serverId);
          if ((current?.revision ?? 0) !== input.expectedRevision)
            throw new McpError('mcp-config-changed');
          const endpointChanged = current?.url !== input.url;
          if (input.credentials === 'keep' && input.headers)
            throw new McpError('mcp-invalid-input');
          const credentialVersion =
            (current?.credentialVersion ?? 0) +
            Number(endpointChanged || input.credentials !== 'keep');
          const encryptedHeaders =
            input.credentials === 'replace'
              ? await host({
                  action: 'seal',
                  binding: {
                    serverId: input.serverId,
                    endpoint: input.url,
                    credentialVersion,
                    purpose: 'mcp-headers',
                  },
                  value: mcpHeadersSchema.parse(input.headers ?? {}),
                })
              : input.credentials === 'clear' || endpointChanged
                ? null
                : (current?.encryptedHeaders ?? null);
          const server = mcpServerSchema.parse({
            serverId: input.serverId,
            name: input.name,
            url: input.url,
            timeoutMs: input.timeoutMs,
            revision: input.expectedRevision + 1,
            credentialVersion,
            catalogRevision: current?.catalogRevision ?? 0,
            generation: null,
            encryptedHeaders,
            removed: false,
            tools: endpointChanged ? [] : (current?.tools ?? []),
          });
          await disconnect(server.serverId);
          await store.saveMcpServer({ server, expectedRevision: input.expectedRevision });
        } else if (input.action === 'remove') {
          const server = find(input.serverId);
          await disconnect(server.serverId);
          await store.saveMcpServer({
            server: {
              ...server,
              revision: input.expectedRevision + 1,
              generation: null,
              encryptedHeaders: null,
              removed: true,
            },
            expectedRevision: input.expectedRevision,
          });
        } else if (input.action === 'test') {
          await disconnect(input.serverId);
          await reload();
          await connect(input.serverId);
        } else if (input.action === 'bind') {
          // Revoke in memory before awaiting the database: no old dispatch may race the commit.
          await disconnect(input.input.serverId);
          await store.saveMcpBinding(input.input);
        } else if (input.action === 'resolve') {
          await store.resolveMcpCall(input);
        }
        return view();
      };
      const result = management.then(action);
      management = result.then(
        () => {},
        () => {},
      );
      return result;
    },
  };
  return {
    api,
    async prepare(run: RunRecord) {
      if (run.conversationMode !== 'work' || !run.workspaceId || disposed) return;
      await reconcile();
      runs.add(run.runId);
      await management;
      await reload();
      await Promise.allSettled(
        bindings
          .filter(
            (b) =>
              b.workspaceId === run.workspaceId &&
              b.enabled &&
              b.tools.length &&
              servers.some((s) => s.serverId === b.serverId && !s.removed),
          )
          .map(async (b) => connect(b.serverId)),
      );
    },
    definitions(run: RunRecord): ToolDefinition[] {
      if (
        pendingSettlements.size ||
        !runs.has(run.runId) ||
        !run.workspaceId ||
        run.conversationMode !== 'work' ||
        disposed
      )
        return [];
      return bindings
        .filter((b) => b.workspaceId === run.workspaceId && b.enabled)
        .flatMap((binding) => {
          const server = servers.find((s) => s.serverId === binding.serverId && !s.removed);
          const connection = connections.get(binding.serverId);
          if (
            !server ||
            !connection?.client ||
            connection.controller.signal.aborted ||
            server.generation !== connection.generation
          )
            return [];
          return binding.tools.flatMap((selected) => {
            const tool = server.tools.find(
              (t) => t.name === selected.name && t.hash === selected.hash,
            );
            if (!tool) return [];
            const snapshot: McpSnapshot = Object.freeze({
              serverId: server.serverId,
              serverName: server.name,
              url: server.url,
              configRevision: server.revision,
              catalogRevision: server.catalogRevision,
              credentialVersion: server.credentialVersion,
              generation: connection.generation,
              workspaceId: binding.workspaceId,
              bindingRevision: binding.revision,
              toolName: tool.name,
              modelName: tool.modelName,
              definitionHash: tool.hash,
              readOnly: selected.readOnly,
            });
            snapshots.add(snapshot);
            return [
              {
                name: tool.modelName,
                description: `[MCP: ${server.name} / ${tool.name}] ${tool.description}`,
                inputSchema: jsonSchema(tool.inputSchema),
                authorizationContext: snapshot,
                effectSource: 'mcp',
                requiresWriteOutcomeConfirmation: !snapshot.readOnly,
                async execute(value: unknown, scope: ToolScope) {
                  await reconcile();
                  const input = mcpInputSchema.parse(value);
                  if (!scope.executionId || !scope.runId || !runs.has(scope.runId))
                    throw new McpError('mcp-unavailable');
                  const { client } = assertSnapshot(snapshot);
                  client.validate(tool, input);
                  scope.signal.throwIfAborted();
                  if (
                    !(await store.beginMcpCall({
                      executionId: scope.executionId,
                      runId: scope.runId,
                      snapshot,
                    }))
                  )
                    throw new McpError('mcp-duplicate-dispatch');
                  let sent = false;
                  try {
                    assertSnapshot(snapshot);
                    scope.signal.throwIfAborted();
                    const signal = AbortSignal.any([
                      scope.signal,
                      connection.controller.signal,
                      lifetime.signal,
                    ]);
                    signal.throwIfAborted();
                    sent = true;
                    const result = await client.call(
                      tool,
                      input,
                      snapshot,
                      signal,
                      server.timeoutMs,
                    );
                    await store.finishMcpCall({
                      executionId: scope.executionId,
                      generation: snapshot.generation,
                      status: 'responded',
                      result,
                    });
                    return result;
                  } catch (error) {
                    const status = !sent ? 'not-sent' : snapshot.readOnly ? 'failed' : 'unknown';
                    await store.finishMcpCall({
                      executionId: scope.executionId,
                      generation: snapshot.generation,
                      status,
                      error: status === 'unknown' ? 'mcp-result-unknown' : 'mcp-call-failed',
                    });
                    throw new McpError(
                      status === 'unknown' ? 'mcp-result-unknown' : 'mcp-call-failed',
                      { cause: error },
                    );
                  }
                },
              },
            ];
          });
        });
    },
    async authorize(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      pending: () => Promise<void>,
      definition: ToolDefinition,
    ) {
      await reconcile();
      const snapshot = definition.authorizationContext as McpSnapshot | undefined;
      if (
        !snapshot ||
        !snapshots.has(snapshot) ||
        definition.name !== execution.name ||
        snapshot.modelName !== execution.name ||
        !runs.has(run.runId) ||
        run.workspaceId !== snapshot.workspaceId
      )
        throw new McpError('mcp-unavailable');
      await reload();
      const { connection, client, server } = assertSnapshot(snapshot);
      client.validate(
        server.tools.find((t) => t.name === snapshot.toolName)!,
        execution.input,
      );
      const scope = await options
        .approve(
          run,
          execution,
          AbortSignal.any([signal, connection.controller.signal, lifetime.signal]),
          pending,
          snapshot,
        )
        .catch((error: unknown) => {
          if (connection.controller.signal.aborted && !signal.aborted)
            throw new McpError('mcp-config-changed', { cause: error });
          throw error;
        });
      await reload();
      assertSnapshot(snapshot);
      return scope;
    },
    async finished(runId: string) {
      runs.delete(runId);
      pendingSettlements.add(runId);
      await reconcile();
    },
    async dispose() {
      disposed = true;
      lifetime.abort();
      await Promise.allSettled([...connections.keys()].map(disconnect));
    },
  };
}
