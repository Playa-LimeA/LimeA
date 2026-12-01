import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { isApprovalSummaryDisplayable, type AgentProtocolTurn } from './protocol-types.ts';

export async function startClaudeApproval(turn: () => AgentProtocolTurn | null) {
  const secret = randomUUID();
  const path = '/permission';
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'limea-permissions', version: '1.0.0' });
    server.registerTool(
      'approve',
      {
        inputSchema: z.object({
          tool_name: z.string().min(1).max(128),
          input: z.record(z.string(), z.unknown()),
        }),
      },
      async ({ tool_name, input }) => {
        const summary = tool_name + '\n' + JSON.stringify(input);
        const scope = turn();
        const decision =
          scope &&
          !scope.signal.aborted &&
          !scope.permissionSignal?.aborted &&
          isApprovalSummaryDisplayable(summary) &&
          tool_name !== 'AskUserQuestion'
            ? await scope.approval(randomUUID(), 'tool', summary)
            : 'deny';
        const result =
          decision === 'allow' && scope && !scope.signal.aborted && !scope.permissionSignal?.aborted
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: 'Permission was not granted.' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      },
    );
    return server;
  });
  const server = createServer((request, response) => {
    if (request.url !== path || request.headers.authorization !== 'Bearer ' + secret) {
      response.writeHead(403).end();
      return;
    }
    void (async () => {
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of request) {
        const data = Buffer.from(chunk);
        length += data.length;
        if (length > 256 * 1024) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(data);
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers))
        if (typeof value === 'string') headers.set(key, value);
      const hasBody = request.method === 'POST' && chunks.length > 0;
      const reply = await handler.fetch(
        new Request('http://127.0.0.1' + path, {
          method: request.method ?? 'GET',
          headers,
          ...(hasBody ? { body: Uint8Array.from(Buffer.concat(chunks)) } : {}),
        }),
      );
      response.writeHead(reply.status, Object.fromEntries(reply.headers));
      if (reply.body)
        Readable.fromWeb(reply.body as ReadableStream<Uint8Array>)
          .on('error', () => response.destroy())
          .pipe(response);
      else response.end();
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('external-agent-approval-unavailable');
  }
  return {
    config: {
      mcpServers: {
        limea_permissions: {
          type: 'http',
          url: 'http://127.0.0.1:' + address.port + path,
          headers: { Authorization: 'Bearer ' + secret },
        },
      },
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
