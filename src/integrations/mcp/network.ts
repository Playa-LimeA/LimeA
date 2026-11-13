import { fetch as fetchHttp, type Agent } from 'undici';
import {
  createPinnedAgent,
  isPublicAddress,
  resolveAddressesFromDns,
} from '../../infrastructure/web/network.ts';
import { MCP_LIMITS, McpError, mcpUrlSchema } from '../../shared/contracts/mcp.ts';

/** Every transport request uses a pinned, public address and the exact saved endpoint. */
export function createMcpNetwork(endpoint: string) {
  const url = new URL(mcpUrlSchema.parse(endpoint));
  const agents = new Set<Agent>();
  const lifetime = new AbortController();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const target = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (target.href !== url.href) throw new McpError('mcp-endpoint-changed');
    const signal = AbortSignal.any([lifetime.signal, ...(init?.signal ? [init.signal] : [])]);
    signal.throwIfAborted();
    const addresses = await resolveAddressesFromDns(url.hostname);
    signal.throwIfAborted();
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address)))
      throw new McpError('mcp-public-network-required');
    const agent = createPinnedAgent(url.hostname, addresses);
    agents.add(agent);
    const release = () => {
      agents.delete(agent);
      void agent.destroy().catch(() => {});
    };
    try {
      const response = await fetchHttp(url, {
        method: init?.method ?? 'GET',
        headers: init?.headers as Record<string, string>,
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
        signal,
        redirect: 'manual',
        dispatcher: agent,
      });
      if (response.status >= 300 && response.status < 400)
        throw new McpError('mcp-redirect-denied');
      const headers = new Headers();
      response.headers.forEach((value, name) => headers.set(name, value));
      if (!response.body) {
        release();
        return new Response(null, { status: response.status, headers });
      }
      const events = headers.get('content-type')?.includes('text/event-stream');
      const reader = response.body.getReader();
      let bytes = 0,
        previousLf = false;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read();
            if (chunk.done) {
              controller.close();
              release();
              return;
            }
            for (const byte of chunk.value) {
              if (++bytes > MCP_LIMITS.messageBytes) throw new McpError('mcp-message-too-large');
              // Both LF/LF and CRLF/CRLF delimit SSE events; CR is ignored for delimiter recognition.
              if (events && byte !== 13) {
                if (byte === 10 && previousLf) bytes = 0;
                previousLf = byte === 10;
              }
            }
            controller.enqueue(chunk.value);
          } catch (error) {
            controller.error(error);
            await reader.cancel().catch(() => {});
            release();
          }
        },
        async cancel() {
          await reader.cancel().catch(() => {});
          release();
        },
      });
      return new Response(body, { status: response.status, headers });
    } catch (error) {
      release();
      throw error;
    }
  };
  return {
    fetch,
    async close() {
      lifetime.abort();
      await Promise.allSettled([...agents].map((a) => a.destroy()));
      agents.clear();
    },
  };
}
