import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { mcpRequestSchema, type McpView } from '../../shared/contracts/mcp';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { reviewConnectionRequest } from './connection-request-review';
import type { createBackendHost } from '../backend/backend-host';

export function registerMcpIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame(event: IpcMainInvokeEvent): void;
}) {
  ipcMain.handle(DESKTOP_IPC.mcpRequest, async (event, raw: unknown) => {
    try {
      options.assertMainFrame(event);
      const input = mcpRequestSchema.parse(raw);
      await options.backend.start();
      options.assertMainFrame(event);
      if (
        input.action === 'resolve' ||
        (input.action === 'bind' && input.input.tools.some((t) => t.readOnly))
      ) {
        const parent = BrowserWindow.fromWebContents(event.sender);
        if (!parent) throw new Error('mcp-unavailable');
        const view = await options.backend.request<McpView>({
          type: 'mcp',
          input: { action: 'list' },
        });
        let details: string;
        if (input.action === 'resolve') {
          const call = view.calls.find(
            (c) =>
              c.executionId === input.executionId &&
              c.revision === input.expectedRevision &&
              c.status === 'unknown',
          );
          if (!call) throw new Error('mcp-resolution-stale');
          details = `${call.snapshot.serverName} / ${call.snapshot.toolName}\n${call.snapshot.url}\n${JSON.stringify(call.input, null, 2)}\n\n结论 / Conclusion: ${input.conclusion}\n${input.note}`;
        } else {
          const server = view.servers.find((s) => s.serverId === input.input.serverId);
          if (!server) throw new Error('mcp-server-missing');
          if (server.revision !== input.input.serverRevision) throw new Error('mcp-config-changed');
          details = `${server.name}\n${server.url}\n\n${input.input.tools
            .filter((t) => t.readOnly)
            .map((t) => t.name)
            .join('\n')}`;
        }
        const accepted = await reviewConnectionRequest({
          parent,
          title:
            input.action === 'resolve'
              ? '核对 MCP 调用 / Review MCP call'
              : '信任只读工具 / Trust read-only tools',
          introduction:
            input.action === 'resolve'
              ? '请到远程服务核实实际结果。此操作仅记录核对结论，不重发请求。\nVerify the remote outcome. This records your conclusion without resending.'
              : '所列工具将在请求审批和自动审批档位自动放行。请确认它们不会修改外部数据；服务端的声明不构成保证。\nThese tools will run automatically. Confirm they do not change external data.',
          requestText: details,
          confirmLabel: '确认 / Confirm',
        });
        if (!accepted) throw new Error('mcp-review-cancelled');
        options.assertMainFrame(event);
      }
      return { ok: true, value: await options.backend.request({ type: 'mcp', input }) };
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error && typeof error.code === 'string'
          ? error.code
          : error instanceof Error && /^mcp-[a-z-]+$/.test(error.message)
            ? error.message
            : 'mcp-operation-failed';
      return { ok: false, code };
    }
  });
  return () => ipcMain.removeHandler(DESKTOP_IPC.mcpRequest);
}
