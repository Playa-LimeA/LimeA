import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import {
  ConnectionError,
  connectionRequestSchema,
  connectionViewSchema,
} from '../../shared/contracts/connections';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { reviewAndResolveWrite } from './connection-review';
import { reviewConnectionRequest } from './connection-request-review';
import type { createBackendHost } from '../backend/backend-host';
import type { PluginSettingsView } from '../../shared/contracts/plugin-management';

export function registerConnectionIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame(event: IpcMainInvokeEvent): void;
}) {
  ipcMain.handle(DESKTOP_IPC.connectionRequest, async (event, raw: unknown) => {
    try {
      options.assertMainFrame(event);
      const input = connectionRequestSchema.parse(raw);
      await options.backend.start();
      options.assertMainFrame(event);
      if (input.request.action === 'grant' && input.request.allowed) {
        const current = (await options.backend.request({
          type: 'get-plugin-settings',
        })) as PluginSettingsView;
        const plugin = current.plugins.find((item) => item.id === input.pluginId);
        const access = plugin?.connectionAccess;
        if (
          !plugin ||
          plugin.status !== 'active' ||
          !access ||
          access.digest !== input.digest ||
          access.installationId !== input.installationId ||
          ![
            'notion-read',
            'notion-read-write',
            'gmail-modify',
            'github-repository',
            'todoist-read-write',
            'dida365-read-write',
            'baidu-netdisk-read-write',
          ].includes(access.permissionLabel)
        )
          throw new ConnectionError('connection-grant-unavailable');
        const view = connectionViewSchema.parse(
          await options.backend.request({
            type: 'connections',
            input: { ...input, request: { action: 'view' } },
          }),
        );
        const connection = view.connection;
        if (!connection || connection.status !== 'connected')
          throw new ConnectionError('connection-grant-unavailable');
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window) throw new ConnectionError('connection-grant-unavailable');
        const write = access.permissionLabel === 'notion-read-write';
        const gmail = access.permissionLabel === 'gmail-modify';
        const github = access.permissionLabel === 'github-repository';
        const todoist = access.permissionLabel === 'todoist-read-write';
        const dida365 = access.permissionLabel === 'dida365-read-write';
        const baiduNetdisk = access.permissionLabel === 'baidu-netdisk-read-write';
        const decision = await dialog.showMessageBox(window, {
          type: 'warning',
          title: github
            ? '允许插件使用 GitHub / Allow GitHub access'
            : gmail
              ? '允许插件使用 Gmail / Allow Gmail access'
              : todoist
                ? '允许插件使用 Todoist / Allow Todoist access'
                : dida365
                  ? '允许插件使用滴答清单 / Allow Dida365 access'
                  : baiduNetdisk
                    ? '允许插件使用百度网盘 / Allow Baidu Netdisk access'
                    : '允许插件使用 Notion / Allow Notion access',
          message: github
            ? `允许 ${plugin.name} 使用 GitHub 账号 ${connection.workspaceName}？`
            : gmail
              ? `允许 ${plugin.name} 使用邮箱 ${connection.workspaceName}？`
              : todoist
                ? `允许 ${plugin.name} 使用 Todoist 账号 ${connection.workspaceName}？`
                : dida365
                  ? `允许 ${plugin.name} 使用滴答清单账号？`
                  : baiduNetdisk
                    ? `允许 ${plugin.name} 使用百度网盘账号 ${connection.workspaceName}？`
                    : `允许插件 ${plugin.name} 使用工作区“${connection.workspaceName}”？\nAllow ${plugin.name} to use workspace “${connection.workspaceName}”?`,
          detail: github
            ? '可操作你安装 LimeA Connector 时授权的仓库。写入确认跟随当前会话的权限设置，实际操作受 GitHub 授权权限限制。'
            : gmail
              ? '可搜索和阅读邮件、创建草稿、发送邮件、整理标签和移入回收站。操作确认跟随当前会话的权限设置。'
              : todoist
                ? '可读取和筛选你的任务、项目、分区、标签与评论，并请求创建、修改、完成、重开或删除任务及新建项目与评论。写入确认跟随当前会话的权限设置。'
                : dida365
                  ? '可读取你的清单与任务（含收集箱），并请求创建、修改、完成或删除任务及管理清单。写入确认跟随当前会话的权限设置。'
                  : baiduNetdisk
                    ? '可浏览和搜索你的百度网盘授权目录（个人应用默认位于 /apps/<应用名>/）、查看容量与文件元数据，并请求新建文件夹、重命名、移动、复制或删除文件。写入确认跟随当前会话的权限设置。'
                    : write
                      ? '插件可读取授权的工作区成员及共享内容，并请求修改页面、数据库、视图和评论。每次修改还需单独确认。实际范围取决于 Notion 授权。\nThe plugin can read authorized workspace members and shared content and request changes; every write requires separate confirmation.'
                      : '插件可读取你共享的页面、数据库和评论。实际范围取决于 Notion 授权。\nThe plugin can read shared content subject to Notion authorization.',
          buttons: ['取消 / Cancel', '允许 / Allow'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (decision.response !== 1) throw new ConnectionError('connection-grant-cancelled');
        options.assertMainFrame(event);
        const fresh = (await options.backend.request({
          type: 'get-plugin-settings',
        })) as PluginSettingsView;
        const next = fresh.plugins.find((item) => item.id === input.pluginId);
        if (
          !next ||
          next.status !== 'active' ||
          next.connectionAccess?.digest !== input.digest ||
          next.connectionAccess.installationId !== input.installationId ||
          next.connectionAccess.permissionLabel !== access.permissionLabel
        )
          throw new ConnectionError('connection-grant-unavailable');
        return {
          ok: true,
          value: connectionViewSchema.parse(
            await options.backend.request({
              type: 'connections',
              input: {
                ...input,
                request: {
                  action: 'grant',
                  allowed: true,
                  expectedConnectionId: connection.id,
                  expectedGeneration: connection.generation,
                },
              },
            }),
          ),
        };
      }
      if (input.request.action === 'resolve-unknown') {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window) throw new Error('connection-resolution-unavailable');
        const value = await reviewAndResolveWrite(
          { ...input, request: input.request },
          (next) => options.backend.request({ type: 'connections', input: next }),
          (record) =>
            reviewConnectionRequest({
              parent: window,
              title: '核对写入结果 / Review changes',
              introduction:
                '请先到对应账号核对以下请求的实际结果。解除后，再次提交可能产生重复内容。\nReview the actual result in the connected account. A new attempt may create duplicates.',
              requestText: `${record.workspaceName ?? '原工作区未知 / Original workspace unknown'}${record.workspaceId ? ` (${record.workspaceId})` : ''}\n\n${record.inputJson}`,
              confirmLabel: '已核对，允许重新审批 / Confirm',
            }),
          () => options.assertMainFrame(event),
        );
        return { ok: true, value };
      }
      return {
        ok: true,
        value: connectionViewSchema.parse(
          await options.backend.request({ type: 'connections', input }),
        ),
      };
    } catch (error) {
      return {
        ok: false,
        code:
          error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'connection-operation-failed',
      };
    }
  });
  return () => ipcMain.removeHandler(DESKTOP_IPC.connectionRequest);
}
