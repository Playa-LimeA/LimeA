import { createHash } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import type { McpClientFactory } from '../../application/ports/mcp-client.ts';
import {
  MCP_LIMITS,
  McpError,
  mcpDefinitionSchema,
  mcpInputSchema,
  mcpResultSchema,
  type McpResult,
  type McpSnapshot,
} from '../../shared/contracts/mcp.ts';
import { createMcpNetwork } from './network.ts';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
function localSchema(value: unknown) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (
      ['$ref', '$dynamicRef', '$recursiveRef'].includes(key) &&
      typeof child === 'string' &&
      !child.startsWith('#')
    )
      throw new McpError('mcp-remote-schema-denied');
    localSchema(child);
  }
}
export function normalizeMcpResult(
  value: { content?: unknown[]; structuredContent?: unknown; isError?: boolean | undefined },
  snapshot: McpSnapshot,
): McpResult {
  if (value.isError) throw new McpError('mcp-server-error');
  const result: McpResult = {
    type: 'mcp',
    version: 1,
    serverId: snapshot.serverId,
    serverName: snapshot.serverName,
    toolName: snapshot.toolName,
    definitionHash: snapshot.definitionHash,
    text: [],
    omitted: [],
    truncated: false,
  };
  const fits = () => Buffer.byteLength(JSON.stringify(result)) <= MCP_LIMITS.resultBytes;
  for (const entry of value.content ?? []) {
    const block = entry as { type?: string; text?: string };
    if (block.type === 'text' && typeof block.text === 'string') {
      result.text.push(block.text);
      if (!fits()) {
        result.truncated = true;
        result.text.pop();
        let lo = 0,
          hi = block.text.length;
        result.text.push('');
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          result.text[result.text.length - 1] = block.text.slice(0, mid);
          if (fits()) lo = mid;
          else hi = mid - 1;
        }
        result.text[result.text.length - 1] = block.text.slice(0, lo);
        break;
      }
    } else {
      const kind = ['image', 'audio', 'resource', 'resource_link'].includes(block.type ?? '')
        ? block.type!
        : 'unsupported';
      if (!result.omitted.includes(kind)) result.omitted.push(kind);
    }
  }
  if (value.structuredContent !== undefined) {
    result.structuredContent = value.structuredContent as McpResult['structuredContent'];
    if (!fits()) {
      delete result.structuredContent;
      result.truncated = true;
      result.omitted.push('structuredContent');
    }
  }
  // Leave room for omission metadata even when a text block filled the budget.
  while (!fits() && result.text.length) {
    const last = result.text.pop()!;
    if (last.length > 1024) result.text.push(last.slice(0, -1024));
    result.truncated = true;
  }
  return mcpResultSchema.parse(result);
}
export function mcpClientFactory(networkFactory = createMcpNetwork): McpClientFactory {
  return async (options) => {
    const network = networkFactory(options.url);
    const validator = new AjvJsonSchemaValidator();
    let closing = false,
      invalidated = false;
    const invalidate = () => {
      if (closing || invalidated) return;
      invalidated = true;
      options.onClose();
    };
    const client = new Client(
      { name: 'LimeA', version: '1.0.0' },
      {
        capabilities: {},
        inputRequired: { autoFulfill: false },
        jsonSchemaValidator: validator,
        listMaxPages: 8,
        listChanged: {
          tools: {
            autoRefresh: false,
            debounceMs: 0,
            onChanged: (error) => (error ? invalidate() : options.onToolsChanged()),
          },
        },
        versionNegotiation: { mode: 'auto', probe: { timeoutMs: 5000, maxRetries: 0 } },
      },
    );
    client.onclose = invalidate;
    // Pre-negotiation HTTP rejection may be a legitimate legacy probe fallback.
    // After capabilities are known, transport failure must revoke the generation.
    client.onerror = () => {
      if (client.getServerCapabilities()) invalidate();
    };
    const transport = new StreamableHTTPClientTransport(new URL(options.url), {
      fetch: network.fetch,
      requestInit: { headers: options.headers, redirect: 'manual' },
      onInsufficientScope: 'throw',
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
    });
    try {
      await client.connect(transport, { signal: options.signal, timeout: MCP_LIMITS.connectMs });
      const subscription = client.autoOpenedSubscription;
      if (
        client.getProtocolEra() === 'modern' &&
        client.getServerCapabilities()?.tools?.listChanged &&
        !subscription?.honoredFilter.toolsListChanged
      )
        throw new McpError('mcp-notifications-unavailable');
      void subscription?.closed.then(invalidate);
      if (invalidated) throw new McpError('mcp-disconnected');
    } catch (error) {
      await network.close();
      await client.close().catch(() => {});
      throw error;
    }
    return {
      async discover(signal) {
        const { tools } = await client.listTools(undefined, {
          signal,
          timeout: MCP_LIMITS.connectMs,
        });
        if (
          tools.length > MCP_LIMITS.tools ||
          new Set(tools.map((t) => t.name)).size !== tools.length
        )
          throw new McpError('mcp-too-many-tools');
        return tools
          .map((tool) => {
            if (Buffer.byteLength(JSON.stringify(tool)) > MCP_LIMITS.definitionBytes)
              throw new McpError('mcp-definition-too-large');
            localSchema(tool.inputSchema);
            localSchema(tool.outputSchema);
            validator.getValidator(
              tool.inputSchema as Parameters<typeof validator.getValidator>[0],
            );
            if (tool.outputSchema)
              validator.getValidator(
                tool.outputSchema as Parameters<typeof validator.getValidator>[0],
              );
            const hash = createHash('sha256').update(canonical(tool)).digest('hex');
            const modelName =
              'mcp_' +
              createHash('sha256')
                .update(options.serverId + '\0' + tool.name)
                .digest('hex')
                .slice(0, 48);
            return mcpDefinitionSchema.parse({
              name: tool.name,
              modelName,
              description: tool.description ?? '',
              inputSchema: tool.inputSchema,
              ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
              ...(tool.annotations ? { annotations: tool.annotations } : {}),
              hash,
            });
          })
          .sort((a, b) => a.name.localeCompare(b.name));
      },
      validate(tool, input) {
        mcpInputSchema.parse(input);
        if (!validator.getValidator(tool.inputSchema)(input).valid)
          throw new McpError('mcp-invalid-input');
      },
      async call(tool, input, snapshot, signal, timeoutMs) {
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
        const result = await client.callTool(
          { name: tool.name, arguments: input },
          {
            toolDefinition: {
              name: tool.name,
              inputSchema: tool.inputSchema as { type: 'object' },
              ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
            },
            signal: bounded,
            timeout: timeoutMs,
            maxTotalTimeout: timeoutMs,
            resetTimeoutOnProgress: false,
          },
        );
        return normalizeMcpResult(result, snapshot);
      },
      async close() {
        closing = true;
        await network.close();
        await client.close();
      },
    };
  };
}
export const createMcpClient = mcpClientFactory();
